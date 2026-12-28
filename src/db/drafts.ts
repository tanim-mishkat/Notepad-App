import { draftFits, dropDraft, listDrafts, type DraftRef } from './draftStore';
import { getItem, keepNote, saveNoteContent } from './items';

/**
 * Keeps `text` as the note `copyId`: created the first time, brought up to date after.
 * Safe to repeat. `base` is the text this caller last wrote there; without it, a copy
 * that holds something else has that version kept beside it rather than overwritten.
 */
export async function keepRecovered(
  copyId: string,
  text: string,
  name = 'Recovered note',
  parentId: string | null = null,
  base = text,
): Promise<void> {
  const copy = await keepNote(name, parentId, text, copyId);
  // Deleted by the user after they saw it: it stays deleted.
  if (copy.deletedAt != null || copy.content === text) return;
  await saveNoteContent(copyId, text, base);
}

/**
 * Puts a leftover draft where it belongs, then removes it:
 * typed against the stored text → applied to the note; the note changed meanwhile →
 * kept as "(recovered)" beside it; the note is gone → kept as a new note.
 * Throws when storage refuses the write; the draft then stays for a later try.
 */
export async function resolveDraft(ref: DraftRef): Promise<void> {
  const { noteId, draft } = ref;
  const item = await getItem(noteId);
  const note = item?.kind === 'note' ? item : undefined;
  const stored = note?.content ?? '';
  if (note && draftFits(draft, stored)) {
    await saveNoteContent(noteId, draft.text, stored);
  } else if (draft.text.trim() && draft.text !== stored) {
    const name = note ? `${note.name} (recovered)` : undefined;
    await keepRecovered(draft.copyId, draft.text, name, note?.parentId ?? null);
  }
  dropDraft(ref);
}

/** Resolves every draft except those `skip` claims. Returns how many are still waiting. */
export async function resolveAllDrafts(skip: (ref: DraftRef) => boolean = () => false) {
  let waiting = 0;
  for (const ref of listDrafts()) {
    if (skip(ref)) continue;
    await resolveDraft(ref).catch(() => waiting++);
  }
  return waiting;
}
