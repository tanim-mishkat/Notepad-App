// @vitest-environment node
// jsdom's Blob cannot be structured-cloned into fake-indexeddb; Node's can.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  countByKind,
  createItem,
  db,
  deleteItemsForever,
  deleteTrashedForever,
  duplicateItem,
  emptyTrash,
  getBlob,
  getItem,
  getPath,
  importFiles,
  listByKind,
  listChildren,
  listRecent,
  listTrash,
  moveItems,
  putBlob,
  restoreItems,
  searchItems,
  trashItems,
  updateItem,
  withParentKey,
  type Item,
} from './index';

let clock: number;

beforeEach(async () => {
  await db.delete();
  await db.open();
  // A ticking clock keeps time-based ordering deterministic.
  clock = 1000;
  vi.spyOn(Date, 'now').mockImplementation(() => ++clock);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const folder = (name: string, parentId: string | null = null) =>
  createItem({ kind: 'folder', name, parentId });
const note = (name: string, parentId: string | null = null, content = '') =>
  createItem({ kind: 'note', name, parentId, content });
const pdf = (name: string, parentId: string | null = null, body = 'data') =>
  createItem({
    kind: 'pdf',
    name,
    parentId,
    blob: new Blob([body], { type: 'application/pdf' }),
  });
const names = (items: Item[]) => items.map((item) => item.name);
const reload = async (item: Item) => (await getItem(item.id))!;
const text = async (id: string) => (await getBlob(id))?.text();
const row = async (item: Item) => (await db.items.get(item.id))!;

describe('createItem', () => {
  it('fills defaults for a note', async () => {
    const item = await createItem({ kind: 'note' });
    expect(item).toMatchObject({
      name: 'Untitled',
      parentId: null,
      content: '',
      size: 0,
      mime: null,
      pinned: false,
      trashedAt: null,
      deletedAt: null,
      dirty: 1,
      blobDirty: 0,
    });
    expect(await getItem(item.id)).toEqual(item);
  });

  it('measures note size in UTF-8 bytes', async () => {
    expect((await note('a', null, 'é€')).size).toBe(5);
  });

  it('stores a blob with its size and mime', async () => {
    const item = await pdf('a.pdf', null, 'hello');
    expect(item).toMatchObject({ size: 5, mime: 'application/pdf', content: null, blobDirty: 1 });
    expect(await text(item.id)).toBe('hello');
  });

  it('makes names unique among live siblings, before the extension', async () => {
    const first = await pdf('report.pdf');
    expect((await pdf('report.pdf')).name).toBe('report 2.pdf');
    expect((await pdf('Report.pdf')).name).toBe('Report 3.pdf');
    expect((await note('Draft 1.5')).name).toBe('Draft 1.5');
    expect((await note('Draft 1.5')).name).toBe('Draft 1.5 2');
    await folder('v.old');
    expect((await folder('v.old')).name).toBe('v.old 2');

    const dir = await folder('dir');
    expect((await pdf('report.pdf', dir.id)).name).toBe('report.pdf');
    await trashItems([first.id]);
    expect((await pdf('report.pdf')).name).toBe('report.pdf');
  });
});

describe('createItem guards', () => {
  it('refuses a parent that is not a live folder', async () => {
    const trashed = await folder('trashed');
    const gone = await folder('gone');
    const file = await note('file');
    await trashItems([trashed.id]);
    await deleteItemsForever([gone.id]);

    for (const parentId of [trashed.id, gone.id, file.id, 'missing']) {
      await expect(note('lost', parentId)).rejects.toThrow('Folder not found');
    }
    await expect(importFiles([new File(['x'], 'a.md')], trashed.id)).rejects.toThrow(
      'Folder not found',
    );
    expect(await db.items.count()).toBe(3);
  });

  it('rejects content or a blob that does not fit the kind', async () => {
    const blob = new Blob(['x']);
    for (const input of [
      { kind: 'pdf', content: 'x' },
      { kind: 'folder', content: '' },
      { kind: 'note', blob },
      { kind: 'folder', blob },
    ] as const) {
      await expect(createItem(input)).rejects.toThrow('Invalid item');
    }
    expect(await db.items.count()).toBe(0);
    expect(await db.blobs.count()).toBe(0);
  });
});

describe('updateItem and putBlob', () => {
  it('updates content, size and the edit markers', async () => {
    const item = await note('a');
    await db.items.update(item.id, { dirty: 0 });
    await updateItem(item.id, { content: 'héllo', pinned: true });
    const after = await reload(item);
    expect(after).toMatchObject({ content: 'héllo', size: 6, pinned: true, dirty: 1 });
    expect(after.editedAt).toBeGreaterThan(item.editedAt);
  });

  it('keeps renames unique and rejects blank names', async () => {
    await pdf('a.pdf');
    const item = await pdf('b.pdf');
    await updateItem(item.id, { name: 'a.pdf' });
    expect((await reload(item)).name).toBe('a 2.pdf');
    await expect(updateItem(item.id, { name: '  ' })).rejects.toThrow('Name is required');
  });

  it('guards a change of parent', async () => {
    const dir = await folder('dir');
    await expect(updateItem(dir.id, { parentId: dir.id })).rejects.toThrow(
      'Cannot move a folder into itself',
    );
  });

  it('replaces blob bytes', async () => {
    const item = await pdf('a.pdf');
    await db.items.update(item.id, { dirty: 0, blobDirty: 0 });
    await putBlob(item.id, new Blob(['longer data'], { type: 'image/png' }));
    expect(await reload(item)).toMatchObject({
      size: 11,
      mime: 'image/png',
      dirty: 1,
      blobDirty: 1,
    });
    expect(await text(item.id)).toBe('longer data');
  });
});

describe('moveItems', () => {
  it('moves and renames on collision', async () => {
    const dir = await folder('dir');
    await note('a', dir.id);
    const item = await note('a');
    await moveItems([item.id], dir.id);
    expect(await reload(item)).toMatchObject({ parentId: dir.id, name: 'a 2' });
  });

  it('refuses to move a folder into itself or a descendant', async () => {
    const a = await folder('a');
    const b = await folder('b', a.id);
    const c = await folder('c', b.id);
    for (const target of [a, b, c]) {
      await expect(moveItems([a.id], target.id)).rejects.toThrow(
        'Cannot move a folder into itself',
      );
    }
    expect((await reload(a)).parentId).toBeNull();
  });

  it('keeps names unique when several same-named items arrive together', async () => {
    const dir = await folder('dir');
    await pdf('a.pdf', dir.id);
    const moving: string[] = [];
    for (const name of ['x', 'y', 'z']) {
      const from = await folder(name);
      moving.push((await pdf('a.pdf', from.id)).id);
    }
    await moveItems(moving, dir.id);
    expect(names(await listChildren(dir.id))).toEqual(['a 2.pdf', 'a 3.pdf', 'a 4.pdf', 'a.pdf']);
  });

  it('refuses a target that is not a live folder', async () => {
    const item = await note('a');
    const other = await note('b');
    await expect(moveItems([item.id], other.id)).rejects.toThrow('Folder not found');
    await expect(moveItems([item.id], 'missing')).rejects.toThrow('Folder not found');
  });
});

describe('trash', () => {
  it('trashes and restores a tree', async () => {
    const a = await folder('a');
    const b = await folder('b', a.id);
    const item = await note('n', b.id);
    await trashItems([a.id]);
    for (const entry of [a, b, item]) expect((await reload(entry)).trashedAt).not.toBeNull();
    expect(names(await listTrash())).toEqual(['a']);
    expect(await listChildren(null)).toEqual([]);

    await restoreItems([a.id]);
    for (const entry of [a, b, item]) expect((await reload(entry)).trashedAt).toBeNull();
    expect((await reload(item)).parentId).toBe(b.id);
    expect(await listTrash()).toEqual([]);
  });

  it('restores to the root when the parent is trashed or gone', async () => {
    const dir = await folder('dir');
    const first = await note('first', dir.id);
    const second = await note('second', dir.id);
    await trashItems([first.id, second.id]);
    await trashItems([dir.id]);
    await restoreItems([first.id]);
    expect((await reload(first)).parentId).toBeNull();

    await deleteItemsForever([dir.id]);
    const orphan = await note('orphan');
    await db.items.update(orphan.id, withParentKey({ parentId: dir.id, trashedAt: 1 }));
    await restoreItems([orphan.id]);
    expect((await reload(orphan)).parentId).toBeNull();
  });

  it('keeps names unique on restore', async () => {
    const old = await pdf('a.pdf');
    await trashItems([old.id]);
    await pdf('a.pdf');
    await restoreItems([old.id]);
    expect((await reload(old)).name).toBe('a 2.pdf');
  });

  it('keeps names unique across a bulk restore', async () => {
    const trashed: string[] = [];
    for (let i = 0; i < 3; i++) {
      const item = await pdf('a.pdf');
      await trashItems([item.id]);
      trashed.push(item.id);
    }
    await pdf('a.pdf');
    await restoreItems(trashed);
    expect(names(await listChildren(null))).toEqual(['a 2.pdf', 'a 3.pdf', 'a 4.pdf', 'a.pdf']);
  });

  it('leaves what was trashed earlier in the trash when a folder is restored', async () => {
    const dir = await folder('dir');
    const sub = await folder('sub', dir.id);
    const inSub = await note('in sub', sub.id);
    const old = await note('old', dir.id);
    const kept = await note('kept', dir.id);
    await trashItems([old.id]);
    await trashItems([sub.id]);
    const earlier = (await reload(old)).trashedAt;

    await trashItems([dir.id]);
    expect((await reload(old)).trashedAt).toBe(earlier);
    expect(names(await listTrash())).toEqual(['dir']);

    await restoreItems([dir.id]);
    expect(names(await listChildren(dir.id))).toEqual(['kept']);
    expect((await reload(kept)).trashedAt).toBeNull();
    expect(names(await listTrash())).toEqual(['sub', 'old']);

    await restoreItems([sub.id]);
    expect((await reload(inSub)).trashedAt).toBeNull();
    expect((await reload(sub)).parentId).toBe(dir.id);
  });

  it('does not let emptyTrash wipe an item restored at the same time', async () => {
    const first = await note('first', null, 'text');
    await trashItems([first.id]);
    await Promise.all([emptyTrash(), restoreItems([first.id])]);
    expect(await row(first)).toMatchObject({ content: null });
    expect((await row(first)).deletedAt).not.toBeNull();
    expect((await row(first)).trashedAt).not.toBeNull();

    const second = await note('second', null, 'text');
    await trashItems([second.id]);
    await Promise.all([restoreItems([second.id]), emptyTrash()]);
    expect(await row(second)).toMatchObject({
      content: 'text',
      trashedAt: null,
      deletedAt: null,
    });
  });

  it('hides trashed items from recent and search', async () => {
    const dir = await folder('dir');
    const item = await note('match', dir.id, 'match');
    await note('match kept');
    await trashItems([dir.id]);
    expect((await row(item)).deletedAt).toBeNull();
    expect(names(await listRecent())).toEqual(['match kept']);
    expect(names(await searchItems('match'))).toEqual(['match kept']);
  });

  it('leaves hidden tombstones when deleting forever', async () => {
    const dir = await folder('dir');
    const file = await pdf('match.pdf', dir.id);
    const item = await note('match', dir.id, 'match');
    await trashItems([dir.id]);
    expect(await listTrash()).toHaveLength(1);
    await deleteItemsForever([dir.id]);

    for (const { id } of [dir, file, item]) {
      expect(await getItem(id)).toBeUndefined();
      const row = await db.items.get(id);
      expect(row).toMatchObject({ content: null, dirty: 1, blobDirty: 0 });
      expect(row!.deletedAt).not.toBeNull();
    }
    expect(await getBlob(file.id)).toBeUndefined();
    expect(await listChildren(null)).toEqual([]);
    expect(await listChildren(dir.id)).toEqual([]);
    expect(await listRecent()).toEqual([]);
    expect(await listByKind('pdf')).toEqual([]);
    expect(await listTrash()).toEqual([]);
    expect(await searchItems('match')).toEqual([]);
    expect(await getPath(item.id)).toEqual([]);
    expect(Object.values(await countByKind()).every((n) => n === 0)).toBe(true);
  });

  it('empties only the trash', async () => {
    const gone = await pdf('gone.pdf');
    await note('kept');
    await trashItems([gone.id]);
    await emptyTrash();
    expect(await getItem(gone.id)).toBeUndefined();
    expect(await getBlob(gone.id)).toBeUndefined();
    expect(names(await listChildren(null))).toEqual(['kept']);
  });
});

describe('deleteTrashedForever', () => {
  it('deletes only the ids that are still in the trash', async () => {
    const gone = await pdf('gone.pdf');
    const restored = await pdf('restored.pdf');
    const live = await note('live');
    await trashItems([gone.id, restored.id]);
    await restoreItems([restored.id]);
    await deleteTrashedForever([gone.id, restored.id, live.id]);
    expect(await getItem(gone.id)).toBeUndefined();
    expect(await getBlob(gone.id)).toBeUndefined();
    expect(names(await listChildren(null))).toEqual(['live', 'restored.pdf']);
    expect(await text(restored.id)).toBe('data');
  });
});

describe('duplicateItem', () => {
  it('copies a file with its blob', async () => {
    const item = await pdf('a.pdf', null, 'bytes');
    const copy = await duplicateItem(item.id);
    expect(copy).toMatchObject({ name: 'a copy.pdf', parentId: null, size: 5, blobDirty: 1 });
    expect(copy.id).not.toBe(item.id);
    expect(await text(copy.id)).toBe('bytes');
    expect((await duplicateItem(item.id)).name).toBe('a copy 2.pdf');
  });

  it('copies to the root when the parent folder is trashed', async () => {
    const dir = await folder('dir');
    const item = await pdf('a.pdf', dir.id);
    await pdf('a copy.pdf');
    await trashItems([dir.id]);
    const copy = await duplicateItem(item.id);
    expect(copy).toMatchObject({ name: 'a copy 2.pdf', parentId: null, trashedAt: null });
  });

  it('copies a folder recursively, skipping trashed children', async () => {
    const dir = await folder('dir');
    const sub = await folder('sub', dir.id);
    await pdf('a.pdf', sub.id, 'deep');
    const trashed = await note('old', dir.id);
    await trashItems([trashed.id]);

    const copy = await duplicateItem(dir.id);
    expect(copy.name).toBe('dir copy');
    const [subCopy, ...rest] = await listChildren(copy.id);
    expect(rest).toEqual([]);
    expect(subCopy.name).toBe('sub');
    expect(subCopy.id).not.toBe(sub.id);
    const [fileCopy] = await listChildren(subCopy.id);
    expect(await text(fileCopy.id)).toBe('deep');
  });
});

describe('parentKey', () => {
  const expectInStep = async () => {
    for (const { parentId, parentKey } of await db.items.toArray()) {
      expect(parentKey).toBe(parentId ?? '');
    }
  };

  it('follows parentId through create, move, restore and duplicate', async () => {
    const dir = await folder('dir');
    const other = await folder('other');
    const item = await note('n', dir.id);
    await expectInStep();

    await moveItems([item.id], other.id);
    await expectInStep();
    expect(names(await listChildren(other.id))).toEqual(['n']);

    await updateItem(item.id, { parentId: null });
    await expectInStep();
    await updateItem(item.id, { parentId: dir.id });
    await expectInStep();

    await trashItems([item.id]);
    await trashItems([dir.id]);
    await restoreItems([item.id]);
    await expectInStep();
    expect(names(await listChildren(null))).toEqual(['other', 'n']);

    await duplicateItem(other.id);
    await restoreItems([dir.id]);
    await duplicateItem(dir.id);
    await expectInStep();
  });
});

describe('queries', () => {
  it('lists folders, then pinned, then by the sort key', async () => {
    await note('item 10', null, 'xxx');
    await note('Item 2', null, 'x');
    const pinned = await note('z', null, '');
    await folder('zz');
    await pdf('b.pdf', null, 'xx');
    await updateItem(pinned.id, { pinned: true });

    expect(names(await listChildren(null))).toEqual(['zz', 'z', 'b.pdf', 'Item 2', 'item 10']);
    expect(names(await listChildren(null, 'edited'))).toEqual([
      'zz',
      'z',
      'b.pdf',
      'Item 2',
      'item 10',
    ]);
    expect(names(await listChildren(null, 'size'))).toEqual([
      'zz',
      'z',
      'item 10',
      'b.pdf',
      'Item 2',
    ]);
    expect(names(await listChildren(null, 'kind'))).toEqual([
      'zz',
      'z',
      'Item 2',
      'item 10',
      'b.pdf',
    ]);
  });

  it('lists recent files, newest first, up to the limit', async () => {
    const a = await note('a');
    await note('b');
    await folder('dir');
    await note('c');
    await updateItem(a.id, { content: 'new' });
    expect(names(await listRecent())).toEqual(['a', 'c', 'b']);
    expect(names(await listRecent(2))).toEqual(['a', 'c']);
  });

  it('lists and counts by kind', async () => {
    const a = await note('a');
    await note('b');
    const trashed = await note('t');
    await folder('dir');
    await updateItem(a.id, { pinned: true });
    await trashItems([trashed.id]);
    expect(names(await listByKind('note'))).toEqual(['a', 'b']);
    expect(await countByKind()).toEqual({
      folder: 1,
      note: 2,
      doc: 0,
      sheet: 0,
      pdf: 0,
      image: 0,
      file: 0,
    });
  });

  it('searches names before content', async () => {
    await note('Apple pie');
    await note('recipes', null, 'an APPLE a day');
    await note('apple');
    await note('other');
    expect(names(await searchItems(' apple '))).toEqual(['apple', 'Apple pie', 'recipes']);
    expect(await searchItems('apple', 1)).toHaveLength(1);
    expect(await searchItems('   ')).toEqual([]);
  });

  it('builds a breadcrumb from the root', async () => {
    const a = await folder('a');
    const b = await folder('b', a.id);
    const item = await note('n', b.id);
    expect(names(await getPath(item.id))).toEqual(['a', 'b', 'n']);
    expect(await getPath(null)).toEqual([]);
  });
});

describe('importFiles', () => {
  it('imports text as notes and the rest as blobs', async () => {
    const dir = await folder('dir');
    const {
      created: [md, image, log],
    } = await importFiles(
      [
        new File(['# Hi'], 'todo.md'),
        new File(['png'], 'cat.PNG', { type: 'image/png' }),
        new File(['line'], 'server.log', { type: 'text/plain' }),
      ],
      dir.id,
    );
    expect(md).toMatchObject({ kind: 'note', name: 'todo', content: '# Hi', size: 4 });
    expect(await getBlob(md.id)).toBeUndefined();
    expect(image).toMatchObject({ kind: 'image', name: 'cat.PNG', content: null, size: 3 });
    expect(image.parentId).toBe(dir.id);
    expect(await text(image.id)).toBe('png');
    expect(log).toMatchObject({ kind: 'note', name: 'server.log', content: 'line' });
  });

  it('decodes non-UTF-8 text', async () => {
    const {
      created: [item],
    } = await importFiles([new File([new Uint8Array([0x63, 0x61, 0x66, 0xe9])], 'a.txt')]);
    expect(item).toMatchObject({ content: 'café', size: 5 });
  });

  it('keeps names unique within one batch', async () => {
    await pdf('a.pdf');
    const file = () => new File(['x'], 'a.pdf');
    expect(names((await importFiles([file(), file()])).created)).toEqual(['a 2.pdf', 'a 3.pdf']);
  });

  it('keeps going past a file that cannot be read', async () => {
    const unreadable = new File(['x'], 'broken.md');
    vi.spyOn(unreadable, 'arrayBuffer').mockRejectedValue(new Error('unreadable'));
    const { created, failed } = await importFiles([
      new File(['1'], 'first.md'),
      unreadable,
      new File(['2'], 'last.md'),
    ]);
    expect(names(created)).toEqual(['first', 'last']);
    expect(failed).toEqual([{ name: 'broken.md', error: new Error('unreadable') }]);
    expect(await db.items.count()).toBe(2);
  });
});
