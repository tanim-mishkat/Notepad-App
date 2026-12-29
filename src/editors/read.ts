import { fetchBlob, fetchProblem, TOO_LARGE_ELSEWHERE } from '../app/syncControl';
import { getBlob, MAX_UPLOAD_BYTES, type Item } from '../db';
import { isSyncConfigured } from '../sync/config';

/** A file whose bytes cannot be had, with why in words for the user. */
export class Unavailable extends Error {}

/** The bytes, downloaded first if they are only in the cloud. */
export async function readBlob(item: Item): Promise<Blob> {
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

const blobIds = new WeakMap<Blob, number>();
let lastBlobId = 0;
/** Tells one file's bytes from another's, as a key for what belongs to one of them. */
export function blobId(blob: Blob) {
  if (!blobIds.has(blob)) blobIds.set(blob, ++lastBlobId);
  return blobIds.get(blob)!;
}
