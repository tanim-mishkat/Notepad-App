// Edits that were left without being saved, kept for as long as the app stays open, so that
// leaving a picture by accident can be undone. Never written anywhere.
import type { EditState } from './edits';

/** Enough of a picture's bytes to know them again: each read of a file is a new `Blob`. */
type Bytes = Pick<Blob, 'size' | 'type'>;

let left: { id: string; state: EditState; bytes: Bytes; wanted: boolean } | undefined;

/** Remembers what `id` was left with. */
export function leaveDraft(id: string, state: EditState, { size, type }: Bytes) {
  left = { id, state, bytes: { size, type }, wanted: false };
}

/** Asks for the edits back the next time `id` is opened. */
export function wantDraft(id: string) {
  if (left?.id === id) left.wanted = true;
}

/** The edits asked back for `id`, if they are of this picture. Reading does not use them up. */
export function wantedDraft(
  id: string,
  source: EditState['source'],
  bytes: Bytes,
): EditState | undefined {
  if (left?.id !== id || !left.wanted) return undefined;
  const { state } = left;
  return state.source.width === source.width &&
    state.source.height === source.height &&
    left.bytes.size === bytes.size &&
    left.bytes.type === bytes.type
    ? state
    : undefined;
}

export function dropDraft(id: string) {
  if (left?.id === id) left = undefined;
}
