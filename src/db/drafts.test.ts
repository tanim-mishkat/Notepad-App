// @vitest-environment node
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from './db';
import { resolveAllDrafts, resolveDraft } from './drafts';
import { readDraft, writeDraft } from './draftStore';
import {
  createItem,
  deleteItemsForever,
  getItem,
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

describe('resolveDraft', () => {
  it('applies a draft typed against the stored text', async () => {
    const item = await note('one');
    writeDraft(item.id, 'one two', ['one']);
    await resolveDraft(item.id);
    expect(await contentOf(item.id)).toBe('one two');
    expect(readDraft(item.id)).toBeNull();
    expect(await names()).toEqual(['Plan']);
  });

  it('keeps the stored text and saves a stale draft beside it', async () => {
    const item = await note('newer text');
    writeDraft(item.id, 'old draft', ['something else']);
    await resolveDraft(item.id);
    expect(await contentOf(item.id)).toBe('newer text');
    const copy = (await listChildren(null)).find((other) => other.name === 'Plan (recovered)');
    expect(copy?.content).toBe('old draft');
    expect(readDraft(item.id)).toBeNull();
  });

  it('drops a draft that is already saved', async () => {
    const item = await note('same');
    writeDraft(item.id, 'same', ['older']);
    await resolveDraft(item.id);
    expect(await names()).toEqual(['Plan']);
    expect(readDraft(item.id)).toBeNull();
  });

  it('turns the draft of a vanished note into a new note, once', async () => {
    writeDraft('gone-id', 'orphan text', ['x']);
    await resolveDraft('gone-id');
    writeDraft('gone-id', 'orphan text', ['x']);
    await resolveDraft('gone-id');
    const all = await listChildren(null);
    expect(all.map((item) => [item.name, item.content])).toEqual([
      ['Recovered note', 'orphan text'],
    ]);
  });

  it('deleting a note forever discards its draft', async () => {
    const item = await note('one');
    writeDraft(item.id, 'one two', ['one']);
    await deleteItemsForever([item.id]);
    expect(readDraft(item.id)).toBeNull();
  });

  it('resolveAllDrafts skips open editors and reports what is still waiting', async () => {
    const open = await note('a', 'Open');
    const closed = await note('b', 'Closed');
    writeDraft(open.id, 'a1', ['a']);
    writeDraft(closed.id, 'b1', ['b']);
    expect(await resolveAllDrafts((id) => id === open.id)).toBe(0);
    expect(await contentOf(open.id)).toBe('a');
    expect(await contentOf(closed.id)).toBe('b1');
    expect(readDraft(open.id)?.text).toBe('a1');

    writeDraft(closed.id, 'b2', ['b1']);
    const broken = vi.spyOn(db.items, 'get').mockRejectedValue(new Error('disk full'));
    expect(await resolveAllDrafts((id) => id === open.id)).toBe(1);
    expect(readDraft(closed.id)?.text).toBe('b2');
    broken.mockRestore();
  });
});
