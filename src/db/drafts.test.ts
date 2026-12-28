// @vitest-environment node
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from './db';
import { keepRecovered, resolveAllDrafts, resolveDraft } from './drafts';
import { draftEpoch, draftKey, listDrafts, resetDrafts, writeDraft } from './draftStore';
import {
  createItem,
  deleteItemsForever,
  getItem,
  keepNote,
  listChildren,
  saveNoteContent,
  trashItems,
} from './items';

// Node has no localStorage; a plain object with the same methods is enough here.
function fakeLocalStorage() {
  const store: Record<string, unknown> = {};
  const define = (name: string, value: unknown) =>
    Object.defineProperty(store, name, { value, enumerable: false });
  define('getItem', (key: string) => (key in store ? store[key] : null));
  define('setItem', (key: string, value: string) => void (store[key] = value));
  define('removeItem', (key: string) => void delete store[key]);
  return store;
}

beforeEach(async () => {
  vi.stubGlobal('localStorage', fakeLocalStorage());
  await db.delete();
  await db.open();
});

const note = (content: string, name = 'Plan') => createItem({ kind: 'note', name, content });
const names = async () => (await listChildren(null)).map((item) => item.name);
const contentOf = async (id: string) => (await getItem(id))?.content;

describe('saveNoteContent', () => {
  it('writes when the stored text is still the base', async () => {
    const item = await note('one');
    expect(await saveNoteContent(item.id, 'one two', 'one')).toEqual({ conflict: false });
    expect(await contentOf(item.id)).toBe('one two');
    expect((await getItem(item.id))?.size).toBe(7);
    expect(await names()).toEqual(['Plan']);
  });

  it('keeps a version written elsewhere as a conflict copy', async () => {
    const item = await note('one');
    await saveNoteContent(item.id, 'theirs', 'one');
    expect(await saveNoteContent(item.id, 'mine', 'one')).toEqual({ conflict: true });
    expect(await contentOf(item.id)).toBe('mine');
    const copy = (await listChildren(null)).find((other) => other.name === 'Plan (conflict)');
    expect(copy?.content).toBe('theirs');
  });

  it('makes no copy when both sides wrote the same text, or theirs is empty', async () => {
    const item = await note('one');
    await saveNoteContent(item.id, 'same', 'one');
    expect(await saveNoteContent(item.id, 'same', 'one')).toEqual({ conflict: false });
    await saveNoteContent(item.id, '', 'same');
    expect(await saveNoteContent(item.id, 'mine', 'same')).toEqual({ conflict: false });
    expect(await names()).toEqual(['Plan']);
  });

  it('puts the copy at the root when the folder is no longer live', async () => {
    const folder = await createItem({ kind: 'folder', name: 'Work' });
    const item = await createItem({
      kind: 'note',
      name: 'Plan',
      parentId: folder.id,
      content: 'a',
    });
    await saveNoteContent(item.id, 'theirs', 'a');
    await trashItems([folder.id]);
    await saveNoteContent(item.id, 'mine', 'a');
    expect(await names()).toEqual(['Plan (conflict)']);
  });

  it('rejects a note that is gone, and anything that is not a note', async () => {
    const item = await note('one');
    await deleteItemsForever([item.id]);
    await expect(saveNoteContent(item.id, 'x', 'one')).rejects.toThrow('Item not found');
    const folder = await createItem({ kind: 'folder', name: 'Work' });
    await expect(saveNoteContent(folder.id, 'x', '')).rejects.toThrow('Invalid item');
  });
});

describe('keepNote', () => {
  it('creates a note with a given id only once', async () => {
    const first = await keepNote('Copy', null, 'text', 'fixed-id');
    const again = await keepNote('Copy', null, 'other text', 'fixed-id');
    expect(again.id).toBe(first.id);
    expect(await contentOf('fixed-id')).toBe('text');
    expect(await names()).toEqual(['Copy']);
  });
});

describe('drafts', () => {
  /** Writes a draft the way a closed editor leaves it, and returns its reference. */
  const leave = (noteId: string, text: string, base: string, editor = 'e1') => {
    writeDraft(draftKey(noteId, editor), text, [base], `copy-${noteId}-${editor}`);
    return listDrafts(noteId).find((ref) => ref.key === draftKey(noteId, editor))!;
  };
  const all = async () => (await listChildren(null)).map((item) => [item.name, item.content]);

  it('applies a draft typed against the stored text', async () => {
    const item = await note('one');
    await resolveDraft(leave(item.id, 'one two', 'one'));
    expect(await contentOf(item.id)).toBe('one two');
    expect(listDrafts()).toEqual([]);
    expect(await names()).toEqual(['Plan']);
  });

  it('keeps the stored text and saves a stale draft beside it, once', async () => {
    const item = await note('newer text');
    const ref = leave(item.id, 'old draft', 'something else');
    // Two resolutions at once: launch recovery and a second tab.
    await Promise.all([resolveDraft(ref), resolveDraft(ref)]);
    expect(await all()).toEqual([
      ['Plan', 'newer text'],
      ['Plan (recovered)', 'old draft'],
    ]);
    expect(listDrafts()).toEqual([]);
  });

  it('drops a draft that is already saved', async () => {
    const item = await note('same');
    await resolveDraft(leave(item.id, 'same', 'older'));
    expect(await names()).toEqual(['Plan']);
    expect(listDrafts()).toEqual([]);
  });

  it('keeps a draft whose text happens to match an unrelated note', async () => {
    const other = await note('Call Bob', 'Old');
    await trashItems([other.id]);
    const item = await note('newer text');
    await resolveDraft(leave(item.id, 'Call Bob', 'something else'));
    expect(await all()).toEqual([
      ['Plan', 'newer text'],
      ['Plan (recovered)', 'Call Bob'],
    ]);
  });

  it('turns the draft of a vanished note into a new note, once', async () => {
    await resolveDraft(leave('gone-id', 'orphan text', 'x'));
    await resolveDraft(leave('gone-id', 'orphan text', 'x'));
    expect(await all()).toEqual([['Recovered note', 'orphan text']]);
  });

  it('does not bring back a recovered note the user deleted', async () => {
    await resolveDraft(leave('gone-id', 'orphan text', 'x'));
    await deleteItemsForever(['copy-gone-id-e1']);
    await resolveDraft(leave('gone-id', 'orphan text', 'x'));
    expect(await all()).toEqual([]);
  });

  it('brings a recovered note up to date without losing what it held', async () => {
    await keepRecovered('copy', 'first');
    // The editor that wrote "first" knows it, so nothing else needs keeping.
    await keepRecovered('copy', 'first, second', undefined, null, 'first');
    expect(await all()).toEqual([['Recovered note', 'first, second']]);
    // Anyone else cannot know, so the version there is kept too.
    await keepRecovered('copy', 'third');
    expect(await all()).toEqual([
      ['Recovered note', 'third'],
      ['Recovered note (conflict)', 'first, second'],
    ]);
  });

  it('leaves a draft that was rewritten while it was being resolved', async () => {
    const item = await note('one');
    const ref = leave(item.id, 'one two', 'one');
    leave(item.id, 'one two three', 'one');
    await resolveDraft(ref);
    expect(listDrafts(item.id).map((left) => left.draft.text)).toEqual(['one two three']);
  });

  it('deleting a note forever discards its drafts, and only its own', async () => {
    const item = await note('one');
    const kept = await note('two', 'Other');
    leave(item.id, 'one a', 'one', 'e1');
    leave(item.id, 'one b', 'one', 'e2');
    leave(kept.id, 'two a', 'two');
    await deleteItemsForever([item.id]);
    expect(listDrafts().map((ref) => ref.draft.text)).toEqual(['two a']);
  });

  it('erasing removes every draft and changes the epoch', () => {
    leave('a', 'text', 'x');
    const before = draftEpoch();
    resetDrafts();
    expect(listDrafts()).toEqual([]);
    expect(draftEpoch()).not.toBe(before);
  });

  it('resolveAllDrafts skips held drafts and reports what is still waiting', async () => {
    const open = await note('a', 'Open');
    const closed = await note('b', 'Closed');
    const held = leave(open.id, 'a1', 'a');
    leave(closed.id, 'b1', 'b');
    expect(await resolveAllDrafts((ref) => ref.key === held.key)).toBe(0);
    expect(await contentOf(open.id)).toBe('a');
    expect(await contentOf(closed.id)).toBe('b1');
    expect(listDrafts().map((ref) => ref.draft.text)).toEqual(['a1']);

    leave(closed.id, 'b2', 'b1');
    const broken = vi.spyOn(db.items, 'get').mockRejectedValue(new Error('disk full'));
    expect(await resolveAllDrafts((ref) => ref.key === held.key)).toBe(1);
    expect(listDrafts(closed.id).map((ref) => ref.draft.text)).toEqual(['b2']);
    broken.mockRestore();
  });
});
