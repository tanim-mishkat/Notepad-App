import { clearDraft, draftFits, draftIds, parseDraft, rawDraft } from './draftStore';
import { getItem, hasNoteWithContent, keepNote, saveNoteContent } from './items';

/**
 * Puts a leftover draft where it belongs, then removes it:
 * typed against the stored text → applied to the note; the note changed meanwhile →
 * kept as "(recovered)" beside it; the note is gone → kept as a new note.
 * Throws when storage refuses the write; the draft then stays for a later try.
 */
export async function resolveDraft(id: string): Promise<void> {
  const raw = rawDraft(id);
  const draft = parseDraft(raw);
  if (draft) {
    const item = await getItem(id);
    const note = item?.kind === 'note' ? item : undefined;
    const stored = note?.content ?? '';
    if (note && draftFits(draft, stored)) {
      await saveNoteContent(id, draft.text, stored);
    } else if (draft.text.trim() && draft.text !== stored) {
      // A crash between the write and this cleanup must not leave two copies.
      if (!(await hasNoteWithContent(draft.text))) {
        const name = note ? `${note.name} (recovered)` : 'Recovered note';
        await keepNote(name, note?.parentId ?? null, draft.text);
      }
    }
  }
  if (rawDraft(id) === raw) clearDraft(id);
}

/** Resolves every draft except those `skip` claims. Returns how many are still waiting. */
export async function resolveAllDrafts(skip: (id: string) => boolean = () => false) {
  let waiting = 0;
  for (const id of draftIds()) {
    if (skip(id)) continue;
    await resolveDraft(id).catch(() => waiting++);
  }
  return waiting;
}
