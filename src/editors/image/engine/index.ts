// The image engine. Everything runs on the device; re-encoding drops all metadata.
import { bitmapsOrient, load } from './element';
import { outputSize } from './geometry';
import { jpegFrame } from './jpeg';
import { encodesNatively, rasterPlan, render } from './render';
import { isAnimated as moves, sniff, SNIFF_BYTES } from './sniff';
import {
  abortError,
  ImageError,
  MIME,
  throwIfAborted,
  toImageError,
  type Edits,
  type ImageInfo,
  type InFormat,
  type Job,
  type OutFormat,
  type Output,
  type Result,
} from './types';
import type { Reply } from './worker';

export { outputSize } from './geometry';
export { ImageError } from './types';
export type { Edits, ImageErrorCode, ImageInfo, OutFormat, Output, Result } from './types';

/** A worker that has not started by now is given up on. */
const READY_TIMEOUT = 10_000;

/**
 * Baseline, extended or progressive coding. Lossless and arithmetic JPEGs are refused: some
 * browsers "decode" them to a blank picture without a word.
 */
async function isOrdinary(blob: Blob, head: Uint8Array) {
  // Large metadata can push the frame past the first bytes.
  const frame = jpegFrame(head) ?? jpegFrame(new Uint8Array(await blob.arrayBuffer()));
  return frame === undefined || frame <= 2;
}

/** Identifies the file by content and gives it the matching type. */
async function identify(blob: Blob): Promise<{ format: InFormat; typed: Blob; head: Uint8Array }> {
  let head: Uint8Array;
  try {
    head = new Uint8Array(await blob.slice(0, SNIFF_BYTES).arrayBuffer());
  } catch {
    throw new ImageError('unreadable');
  }
  const format = sniff(head);
  if (!format) throw new ImageError('unreadable');
  if (format === 'jpeg' && !(await isOrdinary(blob, head))) throw new ImageError('unreadable');
  return { format, typed: blob.slice(0, blob.size, MIME[format]), head };
}

export async function probe(blob: Blob): Promise<ImageInfo> {
  try {
    const { format, typed, head } = await identify(blob);
    const loaded = await load(typed, format);
    loaded.close();
    return { ...loaded.size, format, animated: await animatedIn(blob, format, head) };
  } catch (error) {
    throw toImageError(error);
  }
}

async function animatedIn(blob: Blob, format: InFormat, head: Uint8Array) {
  // GIF frames can be anywhere in the file.
  return moves(format === 'gif' ? new Uint8Array(await blob.arrayBuffer()) : head, format);
}

/**
 * Whether more than the first frame is there, from the file's bytes alone: nothing is
 * decoded and no job is queued. False for what cannot be read.
 */
export async function isAnimated(blob: Blob): Promise<boolean> {
  try {
    const { format, head } = await identify(blob);
    return await animatedIn(blob, format, head);
  } catch {
    return false;
  }
}

const canEncode = async (format: OutFormat) =>
  format === 'jpeg' ||
  format === 'png' ||
  typeof WebAssembly === 'object' ||
  encodesNatively(MIME[format]);

/** Formats this device can write. */
export async function supportedOutputs(): Promise<OutFormat[]> {
  const all: OutFormat[] = ['jpeg', 'png', 'webp', 'avif'];
  const able = await Promise.all(all.map(canEncode));
  return all.filter((_, i) => able[i]);
}

/** Resolves `null` if no worker could be started here, or given the job. */
function renderInWorker(job: Job, signal?: AbortSignal): Promise<Result | null> {
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') {
    return Promise.resolve(null);
  }
  let worker: Worker;
  try {
    // One worker per image: aborting is ending it, and the encoder's memory goes with it.
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return Promise.resolve(null);
  }
  // Ends the wait for the worker's lock.
  const watch = new AbortController();
  let abort: () => void;
  let timer: ReturnType<typeof setTimeout>;
  return new Promise<Result | null>((resolve, reject) => {
    let started = false;
    abort = () => reject(abortError());
    signal?.addEventListener('abort', abort);
    timer = setTimeout(() => resolve(null), READY_TIMEOUT);
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      if ('lock' in data) {
        clearTimeout(timer);
        try {
          worker.postMessage(job, job.bitmap ? [job.bitmap] : []);
        } catch {
          resolve(null);
          return;
        }
        started = true;
        // Granted only once the worker is gone, even if it went without a word. A time limit
        // could not tell that from a long encode.
        if (data.lock) {
          navigator.locks
            ?.request(data.lock, { signal: watch.signal }, () =>
              reject(new ImageError('too-large')),
            )
            .catch(() => {});
        }
      } else if ('result' in data) {
        resolve(data.result);
      } else {
        reject(new ImageError(data.error));
      }
    };
    // A reply that cannot be read back: in practice, no memory left for it.
    worker.onmessageerror = () => reject(new ImageError('too-large'));
    worker.onerror = (event) => {
      event.preventDefault();
      // After the start, only running out of memory ends it this way.
      if (started) reject(new ImageError('too-large'));
      else resolve(null);
    };
  }).finally(() => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    // Before the worker ends and frees the lock.
    watch.abort();
    worker.terminate();
  });
}

async function run(
  blob: Blob,
  edits: Edits,
  output: Output,
  signal?: AbortSignal,
): Promise<Result> {
  const { maxBytes } = output;
  if (maxBytes !== undefined && !(maxBytes > 0)) throw new ImageError('invalid');
  if (!(await canEncode(output.format))) throw new ImageError('unsupported');
  const { format, typed } = await identify(blob);
  throwIfAborted(signal);
  const loaded = await load(typed, format);
  const job: Job = { blob: typed, format, source: loaded.size, edits, output };
  const rasterize = () => {
    throwIfAborted(signal);
    const { region, size } = rasterPlan(job);
    return loaded.rasterize(region, size);
  };
  const start = async () => {
    throwIfAborted(signal);
    return (await renderInWorker(job, signal)) ?? render(job, signal);
  };
  try {
    outputSize(job.source, edits);
    // A worker has no <img>.
    if (format === 'svg' || format === 'heic' || !(await bitmapsOrient())) {
      job.bitmap = await rasterize();
    }
    try {
      return await start();
    } catch (error) {
      // Some decoders refuse a file that <img> shows: Firefox, a JPEG that opens with EXIF,
      // Chrome, a cut-off one. And what decodes to nothing is checked there.
      if (job.bitmap || !(error instanceof ImageError) || error.code !== 'unreadable') throw error;
      job.bitmap = await rasterize();
      return await start();
    }
  } finally {
    // Does nothing to a bitmap handed to a worker.
    job.bitmap?.close();
    loaded.close();
  }
}

/** Settles when the last job has: two large images at once can exhaust a phone. */
let queue = Promise.resolve();

/** Jobs run one after another, in the order asked for. */
export function processImage(
  blob: Blob,
  edits: Edits,
  output: Output,
  signal?: AbortSignal,
): Promise<Result> {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    // Rejects at once, waiting or running; work on this thread stops at its next step.
    const abort = () => reject(abortError());
    signal?.addEventListener('abort', abort);
    queue = queue.then(async () => {
      try {
        if (!signal?.aborted) resolve(await run(blob, edits, output, signal));
      } catch (error) {
        reject(toImageError(error));
      } finally {
        signal?.removeEventListener('abort', abort);
      }
    });
  });
}
