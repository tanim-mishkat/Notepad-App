// The image engine. Everything runs on the device; re-encoding drops all metadata.
import { bitmapsOrient, load } from './element';
import { decodeScale, outputSize } from './geometry';
import { encodesNatively, render } from './render';
import { isAnimated, sniff, SNIFF_BYTES } from './sniff';
import {
  ImageError,
  MIME,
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

const abortError = () => new DOMException('The operation was aborted.', 'AbortError');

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
  return { format, typed: blob.slice(0, blob.size, MIME[format]), head };
}

export async function probe(blob: Blob): Promise<ImageInfo> {
  try {
    const { format, typed, head } = await identify(blob);
    const loaded = await load(typed, format);
    loaded.close();
    // GIF frames can be anywhere in the file.
    const bytes = format === 'gif' ? new Uint8Array(await blob.arrayBuffer()) : head;
    return { ...loaded.size, format, animated: isAnimated(bytes, format) };
  } catch (error) {
    throw toImageError(error);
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

/** Resolves `null` if no worker could be started here. */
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
  let abort: () => void;
  return new Promise<Result | null>((resolve, reject) => {
    let ready = false;
    abort = () => reject(abortError());
    signal?.addEventListener('abort', abort);
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (data === 'ready') {
        ready = true;
        worker.postMessage(job, job.bitmap ? [job.bitmap] : []);
      } else if ('result' in data) {
        resolve(data.result);
      } else {
        reject(new ImageError(data.error));
      }
    };
    worker.onerror = (event) => {
      event.preventDefault();
      // After the start, only running out of memory ends it this way.
      if (ready) reject(new ImageError('too-large'));
      else resolve(null);
    };
  }).finally(() => {
    signal?.removeEventListener('abort', abort);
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
  const loaded = await load(typed, format);
  const job: Job = { blob: typed, format, source: loaded.size, edits, output };
  const rasterize = () => loaded.rasterize(decodeScale(job.source, edits, format === 'svg'));
  const start = async () => {
    if (signal?.aborted) {
      job.bitmap?.close();
      throw abortError();
    }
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
      // Some decoders refuse a file that <img> shows: Firefox, a JPEG that opens with EXIF.
      if (job.bitmap || !(error instanceof ImageError) || error.code !== 'unreadable') throw error;
      job.bitmap = await rasterize();
      return await start();
    }
  } finally {
    loaded.close();
  }
}

export function processImage(
  blob: Blob,
  edits: Edits,
  output: Output,
  signal?: AbortSignal,
): Promise<Result> {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    // Rejects at once; work on this thread stops at its next step.
    const abort = () => reject(abortError());
    signal?.addEventListener('abort', abort);
    run(blob, edits, output, signal)
      .then(resolve, (error) => reject(toImageError(error)))
      .finally(() => signal?.removeEventListener('abort', abort));
  });
}
