// Edits that were left without being saved, kept for as long as the app stays open, so that
// leaving a file by accident can be undone. Never written anywhere.
import { navigate } from 'wouter/use-browser-location';
import { getItem, type Item } from '../db';
import { itemHref } from '../files/actions';
import { toast } from '../ui/toast';

/** Enough of a file's bytes to know them again: each read of a file is a new `Blob`. */
type Bytes = Pick<Blob, 'size' | 'type'>;

let left: { id: string; state: unknown; bytes: Bytes; wanted: boolean } | undefined;

/** Remembers what `id` was left with. */
export function leaveDraft(id: string, state: unknown, { size, type }: Bytes) {
  left = { id, state, bytes: { size, type }, wanted: false };
}

/** Asks for the edits back the next time `id` is opened. */
export function wantDraft(id: string) {
  if (left?.id === id) left.wanted = true;
}

/** The edits asked back for `id`, if they are of these bytes. Reading does not use them up. */
export function wantedDraft<T>(
  id: string,
  bytes: Bytes,
  fits: (state: T) => boolean = () => true,
): T | undefined {
  if (left?.id !== id || !left.wanted) return undefined;
  const state = left.state as T;
  return left.bytes.size === bytes.size && left.bytes.type === bytes.type && fits(state)
    ? state
    : undefined;
}

export function dropDraft(id: string) {
  if (left?.id === id) left = undefined;
}

const isLive = (id: string) =>
  getItem(id).then(
    (now) => !!now && now.trashedAt === null,
    () => false,
  );

/**
 * Edits that are left unsaved are not lost without a word: they are kept for the session,
 * and the toast brings the file back with them.
 */
export async function discardWithUndo(item: Item, state: unknown, blob: Blob) {
  const stayed = location.pathname === itemHref(item);
  // A file that was deleted has its own Undo.
  if (!(await isLive(item.id))) return;
  // Still on its page, the file broke or was replaced: there is nothing to bring back.
  if (stayed) return toast('Edits discarded');
  leaveDraft(item.id, state, blob);
  toast('Edits discarded', {
    label: 'Undo',
    run: () => {
      wantDraft(item.id);
      navigate(itemHref(item), { state: { inApp: true } });
      // Wanted by the screen this opens only: a file deleted meanwhile does not keep it.
      void isLive(item.id).then((live) => live || dropDraft(item.id));
    },
  });
}
