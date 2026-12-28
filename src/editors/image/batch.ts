// One format and size for many images. The engine takes one at a time; this is the loop.
import { fetchBlob, fetchProblem, TOO_LARGE_ELSEWHERE } from '../../app/syncControl';
import { getBlob, MAX_UPLOAD_BYTES, type Item } from '../../db';
import { errorMessage, isQuotaError } from '../../files/errors';
import { isSyncConfigured } from '../../sync/config';
import { withinSide } from './edits';
import { probe, processImage, type Edits, type Output } from './engine';
import { isAnimated, sniff, SNIFF_BYTES } from './engine/sniff';
import { saveBeside } from './save';

export interface BatchOptions {
  output: Output;
  /** Longest side in pixels; larger pictures are reduced to it. */
  maxSide?: number;
}

export interface BatchProgress {
  /** Images finished, saved or not. */
  done: number;
  total: number;
  /** Name of the one being worked on. */
  current: string;
}

export interface BatchResult {
  saved: Item[];
  failed: { name: string; message: string }[];
  total: number;
  cancelled: boolean;
}

export const imagesOf = (items: Item[]) => items.filter((item) => item.kind === 'image');

class Unavailable extends Error {}

/** The bytes, downloaded first if they are only in the cloud. */
async function read(item: Item): Promise<Blob> {
  const local = await getBlob(item.id);
  if (local) return local;
  if (!item.size || !isSyncConfigured)
    throw new Unavailable('This file is empty. Import it again.');
  if (item.size > MAX_UPLOAD_BYTES) throw new Unavailable(TOO_LARGE_ELSEWHERE);
  try {
    return await fetchBlob(item.id);
  } catch (error) {
    throw new Unavailable(fetchProblem(error));
  }
}

/** How many of the images on this device move. Ones only in the cloud are not fetched to see. */
export async function countAnimated(items: Item[]): Promise<number> {
  let count = 0;
  for (const item of imagesOf(items)) {
    try {
      const blob = await getBlob(item.id);
      if (!blob) continue;
      const head = new Uint8Array(await blob.slice(0, SNIFF_BYTES).arrayBuffer());
      const format = sniff(head);
      // GIF frames can be anywhere in the file.
      const bytes = format === 'gif' ? new Uint8Array(await blob.arrayBuffer()) : head;
      if (format && isAnimated(bytes, format)) count++;
    } catch {
      // Unreadable here is reported by the run itself.
    }
  }
  return count;
}

/**
 * Saves a converted copy beside each image. One that fails is reported and the rest go on;
 * a full disk ends the run, since nothing after it could be saved either.
 */
export async function runBatch(
  items: Item[],
  { output, maxSide }: BatchOptions,
  onProgress: (progress: BatchProgress) => void,
  signal: AbortSignal,
): Promise<BatchResult> {
  const images = imagesOf(items);
  const result: BatchResult = { saved: [], failed: [], total: images.length, cancelled: false };
  // Cancelling does not wait for a download or a decode that cannot be stopped.
  const cancelled = new Promise<never>((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  cancelled.catch(() => {});
  const unlessCancelled = <T>(work: Promise<T>) => Promise.race([work, cancelled]);

  for (const [done, item] of images.entries()) {
    if (signal.aborted) break;
    onProgress({ done, total: images.length, current: item.name });
    try {
      const blob = await unlessCancelled(read(item));
      const edits: Edits = {};
      if (maxSide) {
        const size = await unlessCancelled(probe(blob));
        if (Math.max(size.width, size.height) > maxSide) edits.resize = withinSide(size, maxSide);
      }
      const made = await unlessCancelled(processImage(blob, edits, output, signal));
      result.saved.push(await saveBeside(item, made.blob, output.format, false));
    } catch (error) {
      if (signal.aborted || (error as Error).name === 'AbortError') break;
      const message =
        error instanceof Unavailable
          ? error.message
          : errorMessage(error, 'Could not convert this image.');
      result.failed.push({ name: item.name, message });
      if (isQuotaError(error)) break;
    }
  }
  result.cancelled = signal.aborted && result.saved.length + result.failed.length < images.length;
  return result;
}
