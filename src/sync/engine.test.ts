// @vitest-environment node
// jsdom's Blob cannot be structured-cloned into fake-indexeddb; Node's can.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyRemote,
  bindAccount,
  clearLocalData,
  countNotInCloud,
  createItem,
  db,
  deleteItemsForever,
  duplicateItem,
  emptyTrash,
  getBlob,
  getItem,
  listChildren,
  listDirty,
  MAX_UPLOAD_BYTES,
  moveItems,
  pendingChanges,
  putBlob,
  restoreItems,
  saveNoteContent,
  setMeta,
  storeDownloadedBlob,
  trashItems,
  updateItem,
  type Item,
} from '../db';
import { createSyncEngine, type SyncEngine } from './engine';
import { installFakeLocks } from './fakeLocks';
import { createFakeRemote } from './fakeRemote';
import { withSyncLock } from './lock';
import { FileError } from './remote';

const USER = 'user-1';
const LATER = 1_000_000;
const HOUR = 3_600_000;

let server: ReturnType<typeof createFakeRemote>;
let engine: SyncEngine;
let clock: number;

beforeEach(async () => {
  await db.delete();
  await db.open();
  clock = 1000;
  vi.spyOn(Date, 'now').mockImplementation(() => ++clock);
  server = createFakeRemote();
  await bindAccount(USER);
  engine = createSyncEngine(server.remote, USER);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const note = (name: string, content = '', parentId: string | null = null) =>
  createItem({ kind: 'note', name, content, parentId });
const folder = (name: string, parentId: string | null = null) =>
  createItem({ kind: 'folder', name, parentId });
const pdf = (name: string, body: string) =>
  createItem({ kind: 'pdf', name, blob: new Blob([body], { type: 'application/pdf' }) });
const row = async (id: string) => (await db.items.get(id))!;
const text = async (id: string) => (await getBlob(id))?.text();
const remoteRow = (id: string) => server.rows.get(id)!;
const remoteText = (id: string) => server.files.get(remoteRow(id).blobPath!)?.text();
const names = async (parentId: string | null = null) =>
  (await listChildren(parentId)).map((item) => item.name);
const byName = async (name: string) =>
  (await db.items.toArray()).find((item) => item.name === name)!;
const allClean = async () => expect(await listDirty()).toEqual([]);

/** Another device replaces a file's bytes. */
function replaceRemoteFile(item: Item, body: string, editedAt = LATER) {
  const blobPath = `${USER}/${item.id}/other-device`;
  server.files.set(blobPath, new Blob([body], { type: 'application/pdf' }));
  server.files.delete(remoteRow(item.id).blobPath!);
  server.edit(item.id, { blobPath, size: body.length, editedAt });
}

describe('basic exchange', () => {
  it('uploads local items and files, after which a run does nothing', async () => {
    const dir = await folder('dir');
    const text1 = await note('n', 'hello', dir.id);
    const file = await pdf('f.pdf', 'bytes');
    await engine.sync();

    expect(remoteRow(text1.id)).toMatchObject({ content: 'hello', parentId: dir.id, rev: 1 });
    expect(await remoteText(file.id)).toBe('bytes');
    expect(remoteRow(file.id).blobPath).toMatch(new RegExp(`^${USER}/${file.id}/`));
    await allClean();

    const before = await db.items.toArray();
    const push = vi.spyOn(server.remote, 'push');
    await engine.sync();
    expect(push).not.toHaveBeenCalled();
    expect(await db.items.toArray()).toEqual(before);
  });

  it('receives remote items, edits, trash and deletion', async () => {
    server.files.set('p', new Blob(['remote bytes']));
    server.add({ id: 'n', name: 'n', content: 'one' });
    server.add({ id: 'f', name: 'f.pdf', kind: 'pdf', blobPath: 'p', size: 12, mime: 'x/y' });
    await engine.sync();
    expect(await getItem('n')).toMatchObject({ content: 'one', dirty: 0 });
    expect(await text('f')).toBe('remote bytes');
    expect((await getBlob('f'))!.type).toBe('x/y');

    server.edit('n', { content: 'two', editedAt: 5 });
    server.edit('f', { trashedAt: 6 });
    await engine.sync();
    expect(await getItem('n')).toMatchObject({ content: 'two' });
    expect((await row('f')).trashedAt).toBe(6);
    expect(await text('f')).toBe('remote bytes');

    server.edit('n', { deletedAt: 7, content: null });
    server.edit('f', { deletedAt: 7, blobPath: null });
    await engine.sync();
    expect(await getItem('n')).toBeUndefined();
    expect((await row('n')).content).toBeNull();
    expect(await getBlob('f')).toBeUndefined();
    await allClean();
  });

  it('sends local edits, trash and deletion', async () => {
    const a = await note('a', 'one');
    const f = await pdf('f.pdf', 'one');
    await engine.sync();
    const firstPath = remoteRow(f.id).blobPath!;

    await updateItem(a.id, { content: 'two', name: 'b' });
    await putBlob(f.id, new Blob(['two']));
    await engine.sync();
    expect(remoteRow(a.id)).toMatchObject({ content: 'two', name: 'b', rev: 2 });
    expect(await remoteText(f.id)).toBe('two');
    expect(server.files.has(firstPath)).toBe(false);

    await trashItems([a.id, f.id]);
    await engine.sync();
    expect(remoteRow(a.id).trashedAt).not.toBeNull();

    await emptyTrash();
    await engine.sync();
    expect(remoteRow(a.id)).toMatchObject({ content: null });
    expect(remoteRow(a.id).deletedAt).not.toBeNull();
    expect(remoteRow(f.id).blobPath).toBeNull();
    expect(server.files.size).toBe(0);
    await allClean();
  });

  it('pages through long lists without splitting folders from their contents', async () => {
    // The folder changed last, so it is on a later page than its contents.
    for (let i = 0; i < 450; i++) server.add({ id: `n${i}`, name: `n${i}`, parentId: 'dir' });
    server.add({ id: 'dir', name: 'dir', kind: 'folder' });
    await engine.sync();
    expect(await names()).toEqual(['dir']);
    expect(await listChildren('dir')).toHaveLength(450);
    await allClean();
  });

  it('sends folders before their contents, and trashes them after', async () => {
    const a = await folder('a');
    const b = await folder('b');
    const inA = await note('n', '', a.id);
    await moveItems([a.id], b.id);
    const push = vi.spyOn(server.remote, 'push');
    const order = () => push.mock.lastCall![0].map((item) => item.id);
    await engine.sync();
    expect(order()).toEqual([b.id, a.id, inA.id]);
    await trashItems([b.id]);
    await engine.sync();
    expect(order()).toEqual([inA.id, a.id, b.id]);
  });
});

describe('edits during a push', () => {
  it('keeps an edit made while its row is being pushed, for the next run', async () => {
    const a = await note('a', 'one');
    const f = await pdf('f.pdf', 'one');
    const { push } = server.remote;
    vi.spyOn(server.remote, 'push').mockImplementationOnce(async (items, user) => {
      const results = await push(items, user);
      await updateItem(a.id, { content: 'two' });
      await putBlob(f.id, new Blob(['two']));
      return results;
    });
    await engine.sync();
    expect(remoteRow(a.id).content).toBe('one');
    expect(await row(a.id)).toMatchObject({ content: 'two', dirty: 1, rev: 1 });
    // The file had not been read by then.
    expect(await remoteText(f.id)).toBe('two');

    await engine.sync();
    expect(remoteRow(a.id).content).toBe('two');
    expect(await remoteText(f.id)).toBe('two');
    expect(server.files.size).toBe(1);
    expect(await db.items.count()).toBe(2);
    await allClean();
  });

  it('keeps a file replaced while its row is being pushed, for the next run', async () => {
    const f = await pdf('f.pdf', 'one');
    const { push } = server.remote;
    vi.spyOn(server.remote, 'push').mockImplementationOnce(async (items, user) => {
      const results = await push(items, user);
      await putBlob(f.id, new Blob(['two']));
      return results;
    });
    await engine.sync();
    expect(await remoteText(f.id)).toBe('one');
    expect(await row(f.id)).toMatchObject({ dirty: 1, blobDirty: 1, rev: 1 });
    await engine.sync();
    expect(await remoteText(f.id)).toBe('two');
    expect(server.files.size).toBe(1);
    await allClean();
  });

  it('removes the new cloud file of an item deleted forever while it was pushed', async () => {
    const f = await pdf('f.pdf', 'one');
    const { push } = server.remote;
    vi.spyOn(server.remote, 'push').mockImplementationOnce(async (items, user) => {
      const results = await push(items, user);
      await deleteItemsForever([f.id]);
      return results;
    });
    await engine.sync();
    await engine.sync();
    expect(remoteRow(f.id).deletedAt).not.toBeNull();
    expect(server.files.size).toBe(0);
  });
});

describe('conflicts', () => {
  it.each([
    ['local', 1, 'mine', 'theirs'],
    ['remote', LATER, 'theirs', 'mine'],
  ])('keeps the losing text when the %s edit is newer', async (_, editedAt, winner, loser) => {
    const dir = await folder('dir');
    const a = await note('a', 'base', dir.id);
    await engine.sync();
    await updateItem(a.id, { content: 'mine' });
    server.edit(a.id, { content: 'theirs', editedAt });
    await engine.sync();

    expect((await getItem(a.id))!.content).toBe(winner);
    expect(remoteRow(a.id).content).toBe(winner);
    const copy = await byName('a (conflict)');
    expect(copy).toMatchObject({ content: loser, parentId: dir.id, kind: 'note' });
    expect(remoteRow(copy.id).content).toBe(loser);
    expect(await db.items.count()).toBe(3);
    await allClean();
  });

  it('makes no copy when the text is the same', async () => {
    const a = await note('a', 'base');
    await engine.sync();
    await updateItem(a.id, { content: 'same' });
    server.edit(a.id, { content: 'same', name: 'renamed', editedAt: LATER });
    await engine.sync();
    expect(await names()).toEqual(['renamed']);
    await allClean();
  });

  it.each([1, LATER])('keeps both files when both were replaced (%i)', async (editedAt) => {
    const f = await pdf('f.pdf', 'base');
    await engine.sync();
    await putBlob(f.id, new Blob(['mine']));
    replaceRemoteFile(f, 'their bytes', editedAt);
    await engine.sync();

    expect(await text(f.id)).toBe('their bytes');
    expect((await row(f.id)).size).toBe(11);
    expect(await remoteText(f.id)).toBe('their bytes');
    const copy = await byName('f (conflict).pdf');
    expect(await text(copy.id)).toBe('mine');
    expect(await remoteText(copy.id)).toBe('mine');
    expect(await db.items.count()).toBe(2);
    expect(server.files.size).toBe(2);
    await allClean();
  });

  it('takes their new file along with our newer rename', async () => {
    const f = await pdf('f.pdf', 'base');
    await engine.sync();
    await updateItem(f.id, { name: 'mine.pdf' });
    replaceRemoteFile(f, 'their bytes', 1);
    await engine.sync();
    expect(await row(f.id)).toMatchObject({ name: 'mine.pdf', size: 11 });
    expect(await text(f.id)).toBe('their bytes');
    expect(remoteRow(f.id).name).toBe('mine.pdf');
    expect(await remoteText(f.id)).toBe('their bytes');
  });

  it('keeps our new file under their newer rename', async () => {
    const f = await pdf('f.pdf', 'base');
    await engine.sync();
    await putBlob(f.id, new Blob(['my bytes']));
    server.edit(f.id, { name: 'theirs.pdf', editedAt: LATER });
    await engine.sync();
    expect(await row(f.id)).toMatchObject({ name: 'theirs.pdf', size: 8 });
    expect(await text(f.id)).toBe('my bytes');
    expect(remoteRow(f.id)).toMatchObject({ name: 'theirs.pdf', size: 8 });
    expect(await remoteText(f.id)).toBe('my bytes');
    expect(server.files.size).toBe(1);
    await allClean();
  });

  it('restores an item we edited and they deleted forever, with its file', async () => {
    const a = await note('a', 'base');
    const f = await pdf('f.pdf', 'bytes');
    await engine.sync();
    await updateItem(a.id, { content: 'mine' });
    await updateItem(f.id, { name: 'g.pdf' });
    server.files.clear();
    server.edit(a.id, { deletedAt: LATER, editedAt: LATER, content: null });
    server.edit(f.id, { deletedAt: LATER, editedAt: LATER, blobPath: null });
    await engine.sync();
    expect(remoteRow(a.id)).toMatchObject({ deletedAt: null, content: 'mine' });
    expect(remoteRow(f.id)).toMatchObject({ deletedAt: null, name: 'g.pdf' });
    expect(await remoteText(f.id)).toBe('bytes');
    expect(await text(f.id)).toBe('bytes');
    await allClean();
  });

  it('sends our copy of a file whose cloud copy went with a delete that was undone', async () => {
    const f = await pdf('f.pdf', 'bytes');
    await engine.sync();
    server.files.clear();
    server.edit(f.id, { name: 'g.pdf', blobPath: null, editedAt: LATER });
    await engine.sync();
    expect(await getItem(f.id)).toMatchObject({ name: 'g.pdf' });
    expect(await text(f.id)).toBe('bytes');
    expect(await remoteText(f.id)).toBe('bytes');
    await allClean();
  });

  it('restores the row alone when we edited a deleted file we never downloaded', async () => {
    server.add({ id: 'f', kind: 'pdf', name: 'f.pdf', blobPath: 'gone', size: 5 });
    await engine.sync();
    await updateItem('f', { name: 'g.pdf' });
    server.edit('f', { deletedAt: LATER, editedAt: LATER, blobPath: null });
    await engine.sync();
    expect(remoteRow('f')).toMatchObject({ name: 'g.pdf', deletedAt: null, blobPath: null });
    expect((await row('f')).needsBlob).toBe(0);
    await expect(duplicateItem('f')).rejects.toThrow('File not downloaded yet');
  });

  it('restores an item we deleted forever and they edited, with its file', async () => {
    const a = await note('a', 'base');
    const f = await pdf('f.pdf', 'bytes');
    await engine.sync();
    await deleteItemsForever([a.id, f.id]);
    server.edit(a.id, { content: 'theirs', editedAt: 1 });
    server.edit(f.id, { name: 'g.pdf', editedAt: 1 });
    await engine.sync();
    expect(await getItem(a.id)).toMatchObject({ content: 'theirs' });
    expect(await getItem(f.id)).toMatchObject({ name: 'g.pdf' });
    expect(await text(f.id)).toBe('bytes');
    expect(remoteRow(a.id).deletedAt).toBeNull();
    await allClean();
  });

  it('settles a rejected push in the same run when the cursor is already past the row', async () => {
    const a = await note('a', 'base');
    await engine.sync();
    await updateItem(a.id, { content: 'mine' });
    server.edit(a.id, { content: 'theirs', editedAt: 1 });
    await setMeta('cursor', { updatedAt: '2027-01-01T00:00:00.000Z', id: 'z' });
    const fetch = vi.spyOn(server.remote, 'fetch');
    await engine.sync();
    expect(fetch).toHaveBeenCalledWith([a.id]);
    expect(remoteRow(a.id)).toMatchObject({ content: 'mine', rev: 3 });
    expect((await byName('a (conflict)')).content).toBe('theirs');
    await allClean();
  });

  it('keeps a row in the folder it was moved to while a push was rejected', async () => {
    const a = await note('a', 'base');
    await engine.sync();
    await updateItem(a.id, { pinned: true });
    const { push } = server.remote;
    vi.spyOn(server.remote, 'push').mockImplementationOnce(async (items, user) => {
      server.add({ id: 'new-folder', kind: 'folder', name: 'new' });
      server.edit(a.id, { parentId: 'new-folder', editedAt: LATER });
      return push(items, user);
    });
    await engine.sync();
    expect((await row(a.id)).parentId).toBe('new-folder');
    await allClean();
  });

  it('sends rows the server has lost as new', async () => {
    const a = await note('a', 'text');
    const f = await pdf('f.pdf', 'bytes');
    await engine.sync();
    server.reset();
    await updateItem(a.id, { pinned: true });
    await updateItem(f.id, { pinned: true });
    await engine.sync();
    expect(remoteRow(a.id)).toMatchObject({ content: 'text', rev: 1 });
    expect(await remoteText(f.id)).toBe('bytes');
    expect(await db.items.count()).toBe(2);
    await allClean();
  });
});

describe('folders', () => {
  it('moves items out of a trashed or deleted folder, safe from Empty trash', async () => {
    const trashed = await folder('trashed');
    const gone = await folder('gone');
    await engine.sync();
    await trashItems([trashed.id]);
    await deleteItemsForever([gone.id]);
    server.add({ id: 'x', name: 'x', parentId: trashed.id });
    server.add({ id: 'y', name: 'y', parentId: gone.id });
    server.add({ id: 'z', name: 'x', parentId: 'never-seen' });
    server.add({ id: 't', name: 't', parentId: gone.id, trashedAt: 5 });
    await engine.sync();
    expect((await names()).sort()).toEqual(['x', 'x 2', 'y']);
    expect((await row('t')).parentId).toBe(gone.id);
    expect(remoteRow('x').parentId).toBeNull();
    expect((await row('x')).editedAt).toBe(1);

    await emptyTrash();
    expect(await names()).toHaveLength(3);
  });

  it('breaks a loop made by moves on two devices', async () => {
    server.add({ id: 'a', kind: 'folder', name: 'a', parentId: 'b' });
    server.add({ id: 'b', kind: 'folder', name: 'b', parentId: 'a' });
    server.add({ id: 'n', name: 'n', parentId: 'b' });
    await engine.sync();
    expect(await names()).toEqual(['a']);
    expect(await names('a')).toEqual(['b']);
    expect(await names('b')).toEqual(['n']);
    await allClean();
  });
});

describe('files', () => {
  const tooBig = async (item: Item) => {
    await db.items.update(item.id, { size: MAX_UPLOAD_BYTES + 1 });
  };

  it('sends the row of a file over the limit, but never the file', async () => {
    const f = await pdf('big.pdf', 'bytes');
    await tooBig(f);
    const upload = vi.spyOn(server.remote, 'upload');
    const push = vi.spyOn(server.remote, 'push');
    await engine.sync();
    await engine.sync();
    expect(upload).not.toHaveBeenCalled();
    expect(push).toHaveBeenCalledTimes(1);
    expect(remoteRow(f.id)).toMatchObject({ name: 'big.pdf', blobPath: null });
    expect(await row(f.id)).toMatchObject({ dirty: 0, blobDirty: 1 });
    expect(await countNotInCloud()).toBe(1);

    // As if the limit had been raised.
    await db.items.update(f.id, { size: 5 });
    await engine.sync();
    expect(await remoteText(f.id)).toBe('bytes');
    expect(await countNotInCloud()).toBe(0);
  });

  it('never drops a file that exists only on this device', async () => {
    const renamed = await pdf('a.pdf', 'a');
    const deleted = await pdf('b.pdf', 'b');
    const replaced = await pdf('c.pdf', 'c');
    for (const item of [renamed, deleted, replaced]) await tooBig(item);
    await engine.sync();
    server.edit(renamed.id, { name: 'renamed.pdf', editedAt: LATER });
    server.edit(deleted.id, { deletedAt: LATER, editedAt: LATER });
    replaceRemoteFile(replaced, 'theirs');
    await engine.sync();

    expect(await getItem(renamed.id)).toMatchObject({ name: 'renamed.pdf' });
    expect(await text(renamed.id)).toBe('a');
    expect(await text(deleted.id)).toBe('b');
    expect(remoteRow(deleted.id).deletedAt).toBeNull();
    expect(await text(replaced.id)).toBe('theirs');
    expect(await text((await byName('c (conflict).pdf')).id)).toBe('c');
  });

  it('keeps asking for a file until it arrives', async () => {
    server.files.set('p', new Blob(['bytes']));
    server.add({ id: 'f', kind: 'pdf', name: 'f.pdf', blobPath: 'p', size: 5 });
    const download = vi.spyOn(server.remote, 'download').mockRejectedValueOnce(new Error('down'));
    expect((await engine.sync()).retryAt).toBeGreaterThan(clock);
    expect(await row('f')).toMatchObject({ needsBlob: 1, name: 'f.pdf' });
    await expect(duplicateItem('f')).rejects.toThrow('File not downloaded yet');

    download.mockResolvedValueOnce(null);
    clock += HOUR;
    await engine.sync();
    expect((await row('f')).needsBlob).toBe(1);

    // Not found: asked for again only after a while.
    await engine.sync();
    expect(download).toHaveBeenCalledTimes(2);
    clock += HOUR;
    await engine.sync();
    expect((await row('f')).needsBlob).toBe(0);
    expect(await text('f')).toBe('bytes');
  });

  it('ignores a download the row no longer refers to', async () => {
    server.add({ id: 'f', kind: 'pdf', name: 'f.pdf', blobPath: 'new', size: 5 });
    await engine.sync();
    const blob = new Blob(['old']);
    expect(await storeDownloadedBlob('f', blob, 'old')).toBeUndefined();
    expect((await row('f')).needsBlob).toBe(1);

    // Replaced on this device before the download finished.
    await putBlob('f', new Blob(['mine']));
    expect(await storeDownloadedBlob('f', blob, 'new')).toBeUndefined();
    expect(await text('f')).toBe('mine');
    await engine.sync();
    expect(await remoteText('f')).toBe('mine');
    expect((await row('f')).needsBlob).toBe(0);
  });

  it('gives copies their own cloud file', async () => {
    const f = await pdf('f.pdf', 'bytes');
    await engine.sync();
    const copy = await duplicateItem(f.id);
    expect(await row(copy.id)).toMatchObject({ rev: null, blobPath: null, needsBlob: 0 });
    await engine.sync();
    expect(remoteRow(copy.id).blobPath).not.toBe(remoteRow(f.id).blobPath);
    await deleteItemsForever([copy.id]);
    await engine.sync();
    expect(await remoteText(f.id)).toBe('bytes');
  });
});

describe('failures', () => {
  const offline = () => Promise.reject(new Error('offline'));

  it('leaves everything unsent dirty, and catches up later', async () => {
    for (let i = 0; i < 150; i++) await note(`n${i}`);
    const { push } = server.remote;
    vi.spyOn(server.remote, 'push').mockImplementationOnce(push).mockImplementationOnce(offline);
    await expect(engine.sync()).rejects.toThrow('offline');
    expect(server.rows.size).toBe(100);
    expect(await listDirty()).toHaveLength(50);
    await engine.sync();
    expect(server.rows.size).toBe(150);
    expect(await db.items.count()).toBe(150);
    await allClean();
  });

  it('does not upload a file again when only the row failed', async () => {
    const f = await pdf('f.pdf', 'bytes');
    const upload = vi.spyOn(server.remote, 'upload');
    vi.spyOn(server.remote, 'push').mockImplementationOnce(offline);
    await expect(engine.sync()).rejects.toThrow('offline');
    await engine.sync();
    expect(upload).toHaveBeenCalledTimes(1);
    expect(await remoteText(f.id)).toBe('bytes');
    expect(server.files.size).toBe(1);
    await allClean();
  });

  describe('when the reply to a push is lost', () => {
    let a: Item;
    let f: Item;

    beforeEach(async () => {
      a = await note('a', 'one');
      f = await pdf('f.pdf', 'one');
      const { push } = server.remote;
      // First the note, then the file.
      for (const id of [a.id, f.id]) {
        vi.spyOn(server.remote, 'push').mockImplementationOnce(async (items, user) => {
          expect(items.map((item) => item.id)).toEqual([id]);
          await push(items, user);
          return offline();
        });
        await expect(engine.sync()).rejects.toThrow('offline');
      }
    });

    it('recognises its own push', async () => {
      await engine.sync();
      expect(await db.items.count()).toBe(2);
      expect(await text(f.id)).toBe('one');
      expect(server.files.size).toBe(1);
      expect(remoteRow(f.id).rev).toBe(1);
      await allClean();
    });

    it('does not take later edits for a conflict', async () => {
      await updateItem(a.id, { content: 'two' });
      await putBlob(f.id, new Blob(['two']));
      await engine.sync();
      expect(remoteRow(a.id).content).toBe('two');
      expect(await remoteText(f.id)).toBe('two');
      expect(await db.items.count()).toBe(2);
      expect(server.files.size).toBe(1);
      await allClean();
    });

    it('still sees an edit made elsewhere since', async () => {
      await updateItem(a.id, { content: 'two' });
      await putBlob(f.id, new Blob(['two']));
      server.edit(a.id, { content: 'theirs', editedAt: LATER });
      server.edit(f.id, { name: 'theirs.pdf', editedAt: LATER });
      await engine.sync();
      expect((await getItem(a.id))!.content).toBe('theirs');
      expect((await byName('a (conflict)')).content).toBe('two');
      expect(await getItem(f.id)).toMatchObject({ name: 'theirs.pdf' });
      expect(await remoteText(f.id)).toBe('two');
      await allClean();
    });
  });
});

describe('accounts and runs', () => {
  it('refuses another account until the device is erased', async () => {
    await note('mine');
    expect(await bindAccount(USER)).toBe(true);
    expect(await bindAccount('user-2')).toBe(false);
    const theirs = createFakeRemote('user-2');
    const other = createSyncEngine(theirs.remote, 'user-2');
    await expect(other.sync()).rejects.toThrow('other-account');
    expect(theirs.rows.size).toBe(0);

    await pdf('f.pdf', 'x');
    await clearLocalData();
    expect(await Promise.all([db.items.count(), db.blobs.count(), db.meta.count()])).toEqual([
      0, 0, 0,
    ]);
    // The old account's engine must not fill the device again.
    server.add({ id: 'n' });
    await expect(engine.sync()).rejects.toThrow('other-account');
    expect(await db.items.count()).toBe(0);

    expect(await bindAccount('user-2')).toBe(true);
    theirs.add({ id: 'm' });
    await other.sync();
    expect(await db.items.count()).toBe(1);
  });

  it('lets new edits go ahead of remaining downloads', async () => {
    for (let i = 0; i < 9; i++) {
      server.files.set(`p${i}`, new Blob(['x']));
      server.add({ id: `f${i}`, kind: 'pdf', name: `${i}.pdf`, blobPath: `p${i}`, size: i });
    }
    const { download } = server.remote;
    let followUp: Promise<unknown> | undefined;
    vi.spyOn(server.remote, 'download').mockImplementation(async (path) => {
      followUp ??= engine.sync();
      return download(path);
    });
    await engine.sync();
    expect(await db.blobs.count()).toBeLessThan(9);
    await followUp;
    expect(await db.blobs.count()).toBe(9);
  });
});

describe('stopping and sessions', () => {
  const hang = () => new Promise<never>(() => undefined);

  it('sends nothing more once stopped during an upload', async () => {
    const f = await pdf('f.pdf', 'bytes');
    const push = vi.spyOn(server.remote, 'push');
    const close = vi.spyOn(server.remote, 'close');
    const { upload } = server.remote;
    vi.spyOn(server.remote, 'upload').mockImplementation(async (path, blob) => {
      await upload(path, blob);
      await note('diary', 'private');
      void engine.sync().catch(() => undefined);
      engine.stop();
    });
    await expect(engine.sync()).rejects.toThrow('Sync stopped');
    await expect(engine.sync()).rejects.toThrow('Sync stopped');
    expect(push).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
    expect((await row(f.id)).rev).toBeUndefined();
    expect(await listDirty()).toHaveLength(2);
  });

  it('sends nothing more once another user is signed in', async () => {
    const f = await pdf('f.pdf', 'bytes');
    const push = vi.spyOn(server.remote, 'push');
    const { upload } = server.remote;
    vi.spyOn(server.remote, 'upload').mockImplementation(async (path, blob) => {
      server.session.userId = 'user-2';
      await upload(path, blob);
    });
    await expect(engine.sync()).rejects.toThrow('session-lost');
    expect(push).not.toHaveBeenCalled();
    expect([...server.files.keys()][0]).toMatch(new RegExp(`^${USER}/${f.id}/`));
    expect(await listDirty()).toHaveLength(1);
  });

  it('names its own user in every push', async () => {
    const push = vi.spyOn(server.remote, 'push');
    await note('a');
    await engine.sync();
    expect(push.mock.lastCall![1]).toBe(USER);
  });

  it('does not take rows fetched as the session ended', async () => {
    server.add({ id: 'n' });
    const { fetch } = server.remote;
    vi.spyOn(server.remote, 'fetch').mockImplementation(async (ids) => {
      server.session.userId = undefined;
      return fetch(ids);
    });
    await expect(engine.sync()).rejects.toThrow('session-lost');
    expect(await db.items.count()).toBe(0);
  });

  it('does not take an empty answer after a lost session for the end of the list', async () => {
    for (let i = 0; i < 510; i++) server.add({ id: `n${i}`, parentId: 'dir' });
    server.add({ id: 'dir', name: 'dir', kind: 'folder' });
    const { listChanges } = server.remote;
    vi.spyOn(server.remote, 'listChanges').mockImplementation(async (cursor, limit) => {
      if (!cursor) return listChanges(cursor, limit);
      server.session.userId = undefined;
      return { changes: [], cursor };
    });
    await expect(engine.sync()).rejects.toThrow('session-lost');
    expect(await names()).toEqual([]);
    expect([...server.rows.values()].filter((item) => item.parentId === null)).toHaveLength(1);

    server.session.userId = USER;
    vi.mocked(server.remote.listChanges).mockRestore();
    await engine.sync();
    expect(await names()).toEqual(['dir']);
    expect(await listChildren('dir')).toHaveLength(510);
  });

  it.each(['listChanges', 'getUserId'] as const)(
    'lets go of the lock when stopped during a %s that never answers',
    async (method) => {
      vi.spyOn(server.remote, method).mockImplementation(hang);
      const run = engine.sync();
      await vi.waitFor(() => expect(server.remote[method]).toHaveBeenCalled());
      engine.stop();
      await expect(run).rejects.toThrow('Sync stopped');
      expect(await withSyncLock(async () => 'erased')).toBe('erased');
    },
  );
});

describe.each(['Web Locks', 'the fallback'])('one run at a time, with %s', (kind) => {
  let locks: ReturnType<typeof installFakeLocks> | undefined;

  beforeEach(() => {
    locks = kind === 'Web Locks' ? installFakeLocks() : undefined;
  });
  afterEach(() => locks?.uninstall());

  it('never overlaps, and queues a single follow-up', async () => {
    const { listChanges } = server.remote;
    let active = 0;
    let most = 0;
    const spy = vi.spyOn(server.remote, 'listChanges').mockImplementation(async (cursor, limit) => {
      most = Math.max(most, ++active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return listChanges(cursor, limit);
    });
    // A second engine stands for another tab.
    const otherTab = createSyncEngine(server.remote, USER);
    const first = engine.sync();
    const second = engine.sync();
    expect(engine.sync()).toBe(second);
    await Promise.all([first, second, otherTab.sync()]);
    expect(most).toBe(1);
    expect(spy).toHaveBeenCalledTimes(3);
    if (locks) expect(locks.requests).toEqual(Array(3).fill('notepad-sync'));
  });

  it('goes on after a failed run', async () => {
    vi.spyOn(server.remote, 'listChanges').mockRejectedValueOnce(new Error('down'));
    await expect(engine.sync()).rejects.toThrow('down');
    await engine.sync();
  });
});

describe('versions', () => {
  it('sees an edit made in the same millisecond as the pushed one', async () => {
    vi.mocked(Date.now).mockReturnValue(5000);
    const a = await note('a', 'one');
    const f = await pdf('f.pdf', 'one');
    const { push } = server.remote;
    vi.spyOn(server.remote, 'push').mockImplementationOnce(async (items, user) => {
      const results = await push(items, user);
      await updateItem(a.id, { content: 'two' });
      await putBlob(f.id, new Blob(['two']));
      return results;
    });
    await engine.sync();
    await engine.sync();
    expect(remoteRow(a.id).content).toBe('two');
    expect(await remoteText(f.id)).toBe('two');
  });

  it('raises editedAt with every kind of edit, even if the clock stands still', async () => {
    vi.mocked(Date.now).mockReturnValue(5000);
    const dir = await folder('dir');
    const a = await note('a');
    const f = await pdf('f.pdf', 'x');
    const edits: [string, () => Promise<unknown>][] = [
      [a.id, () => updateItem(a.id, { pinned: true })],
      [a.id, () => saveNoteContent(a.id, 'text', '')],
      [a.id, () => moveItems([a.id], dir.id)],
      [f.id, () => putBlob(f.id, new Blob(['y']))],
      [a.id, () => trashItems([dir.id])],
      [a.id, () => restoreItems([dir.id])],
      [a.id, () => deleteItemsForever([dir.id])],
    ];
    for (const [id, edit] of edits) {
      const before = (await row(id)).editedAt;
      await edit();
      expect((await row(id)).editedAt).toBeGreaterThan(before);
    }
  });
});

describe('items the server refuses', () => {
  /** The server refuses these ids. */
  function refuse(...ids: string[]) {
    const { push } = server.remote;
    return vi.spyOn(server.remote, 'push').mockImplementation(async (items, user) => [
      ...(await push(
        items.filter((item) => !ids.includes(item.id)),
        user,
      )),
      ...ids.map((id) => ({ id, rev: null, applied: false, error: 'refused' })),
    ]);
  }
  const pushedIds = (push: ReturnType<typeof refuse>) =>
    push.mock.lastCall![0].map((item) => item.id);

  it('syncs the others, and retries a refused row only after a while or an edit', async () => {
    const bad = await pdf('bad.pdf', 'bytes');
    const good = await note('good', 'fine');
    const push = refuse(bad.id);
    const upload = vi.spyOn(server.remote, 'upload');
    expect(await engine.sync()).toMatchObject({ itemFailed: true });
    expect(remoteRow(good.id).content).toBe('fine');

    await updateItem(good.id, { content: 'better' });
    expect(await engine.sync()).toMatchObject({ itemFailed: true });
    expect(pushedIds(push)).toEqual([good.id]);
    expect(remoteRow(good.id).content).toBe('better');

    clock += HOUR;
    await engine.sync();
    expect(pushedIds(push)).toEqual([bad.id]);
    expect(upload).toHaveBeenCalledTimes(1);

    push.mockRestore();
    await updateItem(bad.id, { name: 'fixed.pdf' });
    expect(await engine.sync()).toMatchObject({ itemFailed: false });
    expect(await remoteText(bad.id)).toBe('bytes');
  });

  it('syncs the others when a file is refused, and does not send it every time', async () => {
    const bad = await pdf('bad.pdf', 'x');
    const good = await note('good');
    const upload = vi
      .spyOn(server.remote, 'upload')
      .mockRejectedValue(new FileError('Invalid key'));
    expect(await engine.sync()).toMatchObject({ itemFailed: true });
    expect(await engine.sync()).toMatchObject({ itemFailed: true });
    expect(upload).toHaveBeenCalledTimes(1);
    expect(server.rows.has(good.id)).toBe(true);
    expect((await listDirty()).map((item) => item.id)).toEqual([bad.id]);
  });

  it('goes past a file that cannot be downloaded', async () => {
    for (const [i, id] of ['a', 'b'].entries()) {
      server.files.set(id, new Blob([id]));
      server.add({ id, kind: 'pdf', name: id, blobPath: id, size: i });
    }
    const { download } = server.remote;
    const spy = vi.spyOn(server.remote, 'download').mockImplementation(async (path) => {
      if (path === 'a') throw new FileError('broken');
      return download(path);
    });
    expect(await engine.sync()).toMatchObject({ itemFailed: true });
    expect(await engine.sync()).toMatchObject({ itemFailed: true });
    expect(await text('b')).toBe('b');
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('cleans text the server cannot store, but not on this device', async () => {
    const a = await note('a\0b', 'x\0y \ud83d');
    await engine.sync();
    expect(remoteRow(a.id)).toMatchObject({ name: 'ab', content: 'xy \ufffd' });
    expect(await row(a.id)).toMatchObject({ name: 'a\0b', content: 'x\0y \ud83d' });
    await allClean();

    // Cleaning is not a change of the text.
    server.edit(a.id, { content: 'theirs', editedAt: 1 });
    await updateItem(a.id, { pinned: true });
    await engine.sync();
    expect(await db.items.count()).toBe(1);
    expect((await row(a.id)).content).toBe('theirs');
  });

  it('says so when a row keeps changing on the server', async () => {
    const a = await note('a');
    await engine.sync();
    await updateItem(a.id, { pinned: true });
    const { push } = server.remote;
    vi.spyOn(server.remote, 'push').mockImplementation(async (items, user) => {
      server.edit(a.id, { name: `r${clock}`, editedAt: 1 });
      return push(items, user);
    });
    expect(await engine.sync()).toMatchObject({ unfinished: true });
    expect(await listDirty()).toHaveLength(1);
  });
});

describe('pulling', () => {
  it('downloads nothing again when idle', async () => {
    for (let i = 0; i < 300; i++) await note(`n${i}`, 'text');
    await engine.sync();
    const fetch = vi.spyOn(server.remote, 'fetch');
    await engine.sync();
    await createSyncEngine(server.remote, USER).sync();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('continues from where it was, looking back for rows that were committed late', async () => {
    server.add({ id: 'a' });
    await engine.sync();
    server.wait(-10_000);
    server.add({ id: 'late' });
    const list = vi.spyOn(server.remote, 'listChanges');
    await engine.sync();
    expect(await getItem('late')).toBeDefined();
    const from = Date.parse(list.mock.calls[0][0]!.updatedAt);
    expect(Date.parse('2026-01-01') - from).toBeLessThanOrEqual(30_000);
  });

  it('keeps what an interrupted pull brought, and leaves folders alone until it is done', async () => {
    for (let i = 0; i < 1200; i++) server.add({ id: `n${i}`, name: `n${i}`, parentId: 'dir' });
    server.add({ id: 'dir', name: 'dir', kind: 'folder' });
    const { listChanges } = server.remote;
    let pages = 0;
    vi.spyOn(server.remote, 'listChanges').mockImplementation(async (cursor, limit) => {
      if (++pages === 3) throw new Error('offline');
      return listChanges(cursor, limit);
    });
    await expect(engine.sync()).rejects.toThrow('offline');
    expect(await db.items.count()).toBe(1000);
    expect(await names()).toEqual([]);

    const fetch = vi.spyOn(server.remote, 'fetch');
    await engine.sync();
    expect(fetch.mock.calls.flat(2)).toHaveLength(201);
    expect(await names()).toEqual(['dir']);
    expect(await listChildren('dir')).toHaveLength(1200);
    await allClean();
  });

  it('keeps an item that came into a trashed folder when the trash is emptied meanwhile', async () => {
    const dir = await folder('dir');
    await engine.sync();
    await trashItems([dir.id]);
    server.add({ id: 'n', name: 'n', content: 'text', parentId: dir.id });
    // As left by a pull that was interrupted.
    await applyRemote([remoteRow('n')]);

    await emptyTrash();
    await engine.sync();
    expect(await getItem('n')).toMatchObject({ parentId: null, content: 'text' });
    expect(remoteRow('n').deletedAt).toBeNull();
  });

  it('leaves a note in a folder created elsewhere between listing and fetching it', async () => {
    server.add({ id: 'x', name: 'x', content: 'a' });
    await engine.sync();
    server.edit('x', { content: 'ab', editedAt: 5 });
    const { fetch } = server.remote;
    vi.spyOn(server.remote, 'fetch').mockImplementationOnce(async (ids) => {
      server.add({ id: 'new', kind: 'folder', name: 'New' });
      server.edit('x', { parentId: 'new', editedAt: 6 });
      return fetch(ids);
    });
    await engine.sync();
    await engine.sync();
    expect(remoteRow('x').parentId).toBe('new');
    expect((await row('x')).parentId).toBe('new');
    expect(await names('new')).toEqual(['x']);
  });

  it('finishes while others keep editing, leaving folders for a quieter run', async () => {
    server.add({ id: 'lost', name: 'lost', parentId: 'nowhere' });
    const { listChanges } = server.remote;
    const list = vi.spyOn(server.remote, 'listChanges').mockImplementation(async (...args) => {
      server.add({ id: `n${clock}` });
      return listChanges(...args);
    });
    await engine.sync();
    expect(list.mock.calls.length).toBeLessThan(10);
    expect((await row('lost')).parentId).toBe('nowhere');
    list.mockRestore();
    await engine.sync();
    expect((await row('lost')).parentId).toBeNull();
  });

  it('reads no notes when idle', async () => {
    const dir = await folder('dir');
    for (let i = 0; i < 40; i++) await note(`n${i}`, 'text', i % 2 ? dir.id : null);
    await engine.sync();
    await engine.sync();
    let read = 0;
    const count = (item: Item) => {
      if (item.content) read++;
      return item;
    };
    db.items.hook('reading', count);
    try {
      await engine.sync();
      await moveItems([], null);
      expect(read).toBe(0);
    } finally {
      db.items.hook('reading').unsubscribe(count);
    }
  });

  it('fetches large notes in small batches', async () => {
    for (let i = 0; i < 6; i++) server.add({ id: `n${i}`, size: 400_000 });
    const fetch = vi.spyOn(server.remote, 'fetch');
    await engine.sync();
    expect(fetch.mock.calls.map(([ids]) => ids.length)).toEqual([2, 2, 2]);
  });

  it('does not read notes it has no need for', async () => {
    const dir = await folder('dir');
    for (let i = 0; i < 200; i++) await note(`n${i}`, 'text', dir.id);
    let read = 0;
    const count = (item: unknown) => {
      read++;
      return item;
    };
    db.items.hook('reading', count);
    try {
      await pendingChanges();
      expect(read).toBeLessThan(5);
      await engine.sync();
      server.add({ id: 'new' });
      read = 0;
      await engine.sync();
      expect(read).toBeLessThan(10);
    } finally {
      db.items.hook('reading').unsubscribe(count);
    }
  });
});

describe('note text follows the side that changed it', () => {
  let a: Item;
  const only = async () => {
    const items = await db.items.toArray();
    expect(items).toHaveLength(1);
    return items[0];
  };

  beforeEach(async () => {
    a = await note('a', 'base');
    await engine.sync();
  });

  it.each([1, LATER])('takes their text along with our pin (their edit at %i)', async (at) => {
    await updateItem(a.id, { pinned: true });
    server.edit(a.id, { content: 'theirs', size: 6, editedAt: at });
    await engine.sync();
    expect(await only()).toMatchObject({ content: 'theirs', size: 6, pinned: at === 1 });
    expect(remoteRow(a.id)).toMatchObject({ content: 'theirs', size: 6 });
    await allClean();
  });

  it.each([1, LATER])('keeps our text along with their rename (at %i)', async (at) => {
    await updateItem(a.id, { content: 'mine!' });
    server.edit(a.id, { name: 'renamed', editedAt: at });
    await engine.sync();
    const name = at === 1 ? 'a' : 'renamed';
    expect(await only()).toMatchObject({ content: 'mine!', size: 5, name });
    expect(remoteRow(a.id)).toMatchObject({ content: 'mine!', size: 5, name });
    await allClean();
  });

  it('merges a pin with a rename without a copy', async () => {
    await updateItem(a.id, { pinned: true });
    server.edit(a.id, { name: 'renamed', editedAt: LATER });
    await engine.sync();
    expect(await only()).toMatchObject({ content: 'base', name: 'renamed' });
  });

  it('makes no copy when it moved the note out of a trashed folder by itself', async () => {
    const dir = await folder('dir');
    await moveItems([a.id], dir.id);
    await engine.sync();
    server.edit(dir.id, { trashedAt: LATER, editedAt: LATER });
    vi.spyOn(server.remote, 'push').mockRejectedValueOnce(new Error('offline'));
    await expect(engine.sync()).rejects.toThrow('offline');
    server.edit(a.id, { content: 'theirs', editedAt: LATER });
    await engine.sync();
    expect((await db.items.toArray()).map((item) => item.name).sort()).toEqual(['a', 'dir']);
    expect(await getItem(a.id)).toMatchObject({ content: 'theirs', parentId: null });
  });

  it('compares with the text of the last push, not of the first', async () => {
    await updateItem(a.id, { content: 'second' });
    await engine.sync();
    await updateItem(a.id, { pinned: true });
    server.edit(a.id, { content: 'base', editedAt: 1 });
    await engine.sync();
    expect((await only()).content).toBe('base');
  });

  it('keeps our undo when the reply to a push was lost', async () => {
    await updateItem(a.id, { content: 'second' });
    const { push } = server.remote;
    vi.spyOn(server.remote, 'push').mockImplementationOnce(async (items, user) => {
      await push(items, user);
      throw new Error('offline');
    });
    await expect(engine.sync()).rejects.toThrow('offline');
    await updateItem(a.id, { content: 'base' });
    server.edit(a.id, { pinned: true, editedAt: LATER });
    await engine.sync();
    expect(await only()).toMatchObject({ content: 'base', pinned: true });
    expect(remoteRow(a.id).content).toBe('base');
  });

  it('keeps both texts when it does not know the base', async () => {
    await db.items.update(a.id, { contentBase: undefined });
    await updateItem(a.id, { pinned: true });
    server.edit(a.id, { content: 'theirs', editedAt: 1 });
    await engine.sync();
    expect((await getItem(a.id))!.content).toBe('base');
    expect((await byName('a (conflict)')).content).toBe('theirs');
  });
});

describe('leftovers', () => {
  it('puts a conflict copy at the root when the folder is in the trash', async () => {
    const dir = await folder('dir');
    const a = await note('a', 'base', dir.id);
    await engine.sync();
    await updateItem(a.id, { content: 'mine' });
    server.edit(dir.id, { trashedAt: LATER, editedAt: LATER });
    server.edit(a.id, { content: 'theirs', trashedAt: LATER, editedAt: LATER });
    await engine.sync();
    expect((await getItem(a.id))!.trashedAt).toBe(LATER);
    expect(await byName('a (conflict)')).toMatchObject({ parentId: null, content: 'mine' });
  });

  it('breaks a loop at the same folder wherever it is entered', async () => {
    server.add({ id: '0', kind: 'folder', name: '0', parentId: 'b' });
    server.add({ id: 'a', kind: 'folder', name: 'a', parentId: 'b' });
    server.add({ id: 'b', kind: 'folder', name: 'b', parentId: 'a' });
    await engine.sync();
    expect(await names()).toEqual(['a']);
    expect(await names('b')).toEqual(['0']);
  });

  it('removes an upload the server did not use', async () => {
    const f = await pdf('f.pdf', 'base');
    await engine.sync();
    await putBlob(f.id, new Blob(['mine']));
    vi.spyOn(server.remote, 'push').mockRejectedValueOnce(new Error('offline'));
    await expect(engine.sync()).rejects.toThrow('offline');
    replaceRemoteFile(f, 'theirs');
    await engine.sync();
    const used = [...server.rows.values()].map((item) => item.blobPath).sort();
    expect([...server.files.keys()].sort()).toEqual(used);
  });

  it('reports a full device until there is room, without downloading in vain', async () => {
    server.files.set('p', new Blob(['bytes']));
    server.add({ id: 'f', kind: 'pdf', name: 'f.pdf', blobPath: 'p', size: 5 });
    const download = vi.spyOn(server.remote, 'download');
    const put = vi.spyOn(db.blobs, 'put').mockRejectedValueOnce(new Error('QuotaExceededError'));
    expect(await engine.sync()).toMatchObject({ deviceFull: true });
    expect(await engine.sync()).toMatchObject({ deviceFull: true });
    expect(download).toHaveBeenCalledTimes(1);
    put.mockRestore();
    clock += HOUR;
    expect(await engine.sync()).toMatchObject({ deviceFull: false });
    expect(await text('f')).toBe('bytes');
  });

  it('shows no file rather than the old one when the new one is too big', async () => {
    const f = await pdf('f.pdf', 'small');
    await engine.sync();
    await putBlob(f.id, new Blob(['BIG']));
    await db.items.update(f.id, { size: MAX_UPLOAD_BYTES + 1 });
    await engine.sync();
    expect(remoteRow(f.id)).toMatchObject({ size: MAX_UPLOAD_BYTES + 1, blobPath: null });
    expect(server.files.size).toBe(0);
    expect(await row(f.id)).toMatchObject({ dirty: 0, blobDirty: 1, blobPath: null });
    expect(await text(f.id)).toBe('BIG');
  });

  it('still tells the server of a file that is too big when a newer edit took the row', async () => {
    const f = await pdf('f.pdf', 'small');
    await engine.sync();
    await putBlob(f.id, new Blob(['BIG']));
    await db.items.update(f.id, { size: MAX_UPLOAD_BYTES + 1 });
    server.edit(f.id, { name: 'renamed.pdf', editedAt: LATER });
    await engine.sync();
    const told = { name: 'renamed.pdf', size: MAX_UPLOAD_BYTES + 1, blobPath: null };
    expect(remoteRow(f.id)).toMatchObject(told);
    expect(await text(f.id)).toBe('BIG');

    // Once told, later edits elsewhere cause no more pushes.
    server.edit(f.id, { pinned: true, editedAt: LATER + 1 });
    const push = vi.spyOn(server.remote, 'push');
    await engine.sync();
    expect(push).not.toHaveBeenCalled();
    expect(await text(f.id)).toBe('BIG');
  });

  it('drops its old bytes when another device has a new file that is too big', async () => {
    const f = await pdf('f.pdf', 'small');
    await engine.sync();
    server.edit(f.id, { size: MAX_UPLOAD_BYTES + 1, blobPath: null, editedAt: LATER });
    const upload = vi.spyOn(server.remote, 'upload');
    await engine.sync();
    expect(await getBlob(f.id)).toBeUndefined();
    expect(upload).not.toHaveBeenCalled();
    await expect(duplicateItem(f.id)).rejects.toThrow('File not downloaded yet');
  });

  it('comes to rest when two devices hold different files that are too big', async () => {
    const f = await pdf('f.pdf', 'base');
    await db.items.update(f.id, { size: MAX_UPLOAD_BYTES + 9 });
    const save = async () => ({
      items: await db.items.toArray(),
      blobs: await db.blobs.toArray(),
      meta: await db.meta.toArray(),
    });
    const load = async (device: Awaited<ReturnType<typeof save>>) => {
      await clearLocalData();
      await db.items.bulkPut(device.items);
      await db.blobs.bulkPut(device.blobs);
      await db.meta.bulkPut(device.meta);
    };
    await engine.sync();
    const base = await save();
    const devices = [];
    for (const [i, body] of ['big A', 'big B'].entries()) {
      await load(base);
      await putBlob(f.id, new Blob([body]));
      await db.items.update(f.id, { size: MAX_UPLOAD_BYTES + 1 + i });
      devices.push(await save());
    }

    const revs: number[] = [];
    for (let round = 0; round < 5; round++) {
      for (const [i, body] of ['big A', 'big B'].entries()) {
        await load(devices[i]);
        await engine.sync();
        devices[i] = await save();
        expect(await text(f.id)).toBe(body);
        expect(await db.items.count()).toBe(1);
      }
      revs.push(remoteRow(f.id).rev);
    }
    expect(new Set(revs.slice(1)).size).toBe(1);
  });
});

describe('transfers on a bad connection', () => {
  const failed = () => Promise.reject(new TypeError('Failed to fetch'));

  /** Holds uploads back until `end` is called. */
  function slowUpload() {
    let end = () => {};
    const ended = new Promise<void>((resolve) => (end = resolve));
    const { upload } = server.remote;
    const spy = vi.spyOn(server.remote, 'upload').mockImplementation(async (path, blob) => {
      await ended;
      return upload(path, blob);
    });
    const started = () => vi.waitFor(() => expect(spy).toHaveBeenCalled());
    return { spy, started, end };
  }

  it('syncs everything else when one upload keeps failing', async () => {
    const bad = await pdf('bad.pdf', 'x');
    for (let i = 0; i < 20; i++) await note(`n${i}`, 'x');
    const good = await pdf('good.pdf', 'longer');
    const { upload } = server.remote;
    vi.spyOn(server.remote, 'upload').mockImplementation((path, blob) =>
      path.includes(bad.id) ? failed() : upload(path, blob),
    );
    const report = await engine.sync();
    expect(report).toMatchObject({ itemFailed: false, unfinished: false });
    expect(report.retryAt).toBeGreaterThan(clock);
    expect(server.rows.size).toBe(21);
    expect(await remoteText(good.id)).toBe('longer');
    expect((await listDirty()).map((item) => item.id)).toEqual([bad.id]);
  });

  it('waits longer after each failure, up to a limit, and forgets it on request', async () => {
    await pdf('f.pdf', 'x');
    const upload = vi.spyOn(server.remote, 'upload').mockImplementation(failed);
    const waits: number[] = [];
    for (let i = 0; i < 8; i++) {
      const { retryAt } = await engine.sync();
      waits.push(Math.round((retryAt! - clock) / 1000));
      expect(upload).toHaveBeenCalledTimes(i + 1);
      // Too early.
      expect((await engine.sync()).retryAt).toBe(retryAt);
      expect(upload).toHaveBeenCalledTimes(i + 1);
      clock = retryAt!;
    }
    expect(waits).toEqual([10, 20, 40, 80, 160, 300, 300, 300]);

    await engine.sync();
    engine.forgetFailures();
    upload.mockRestore();
    expect((await engine.sync()).retryAt).toBeNull();
    await allClean();
  });

  it('syncs edits both ways during a long upload', async () => {
    const f = await pdf('f.pdf', 'bytes');
    const a = await note('a', 'one');
    const { spy, started, end } = slowUpload();
    const run = engine.sync();
    await started();
    let next: Promise<unknown> | undefined;
    for (const content of ['two', 'three']) {
      await updateItem(a.id, { content });
      server.add({ id: content, name: content });
      next = engine.sync();
      await vi.waitFor(() => expect(remoteRow(a.id).content).toBe(content));
      await vi.waitFor(async () => expect(await getItem(content)).toBeDefined());
    }
    expect(server.rows.has(f.id)).toBe(false);
    end();
    await run;
    expect(await remoteText(f.id)).toBe('bytes');
    await next;
    expect(spy).toHaveBeenCalledTimes(1);
    await allClean();
  });

  it('uploads a new small file before the large ones that were waiting', async () => {
    for (const body of ['first', 'second one', 'the third one']) await pdf(body, body);
    const order: string[] = [];
    const { upload } = server.remote;
    let next: Promise<unknown> | undefined;
    vi.spyOn(server.remote, 'upload').mockImplementation(async (path, blob) => {
      order.push(await blob.text());
      if (!next) {
        await pdf('new', 'new');
        next = engine.sync();
      }
      return upload(path, blob);
    });
    await engine.sync();
    await next;
    expect(order).toEqual(['first', 'new', 'second one', 'the third one']);
    await allClean();
  });

  it('syncs edits during a long download', async () => {
    server.files.set('p', new Blob(['x']));
    server.add({ id: 'f', kind: 'pdf', blobPath: 'p', size: 1 });
    let end = () => {};
    const ended = new Promise<void>((resolve) => (end = resolve));
    const { download } = server.remote;
    const spy = vi.spyOn(server.remote, 'download').mockImplementation(async (path) => {
      await ended;
      return download(path);
    });
    const run = engine.sync();
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());
    const a = await note('a', 'new');
    const next = engine.sync();
    await vi.waitFor(() => expect(remoteRow(a.id)?.content).toBe('new'));
    end();
    await Promise.all([run, next]);
    expect(await text('f')).toBe('x');
  });

  it('syncs an edit when a download fails, and gets the other files', async () => {
    for (const path of ['bad', 'good']) {
      server.files.set(path, new Blob([path]));
      server.add({ id: path, kind: 'pdf', blobPath: path, size: 1 });
    }
    const { download } = server.remote;
    vi.spyOn(server.remote, 'download').mockImplementation((path) =>
      path === 'bad' ? failed() : download(path),
    );
    const a = await note('a', 'one');
    expect((await engine.sync()).retryAt).not.toBeNull();
    expect(await text('good')).toBe('good');
    await updateItem(a.id, { content: 'two' });
    await engine.sync();
    expect(remoteRow(a.id).content).toBe('two');
  });

  it('uploads once when the item is renamed meanwhile, and again when it is replaced', async () => {
    const f = await pdf('f.pdf', 'one');
    const first = slowUpload();
    let run = engine.sync();
    await first.started();
    await updateItem(f.id, { name: 'renamed.pdf' });
    first.end();
    await run;
    expect(remoteRow(f.id).name).toBe('renamed.pdf');
    await allClean();
    expect(first.spy).toHaveBeenCalledTimes(1);
    first.spy.mockRestore();

    await putBlob(f.id, new Blob(['two']));
    const second = slowUpload();
    run = engine.sync();
    await second.started();
    await putBlob(f.id, new Blob(['new']));
    second.end();
    expect(await run).toMatchObject({ unfinished: true });
    expect(await remoteText(f.id)).toBe('one');
    await engine.sync();
    expect(await remoteText(f.id)).toBe('new');
    expect(server.files.size).toBe(1);
    await allClean();
  });

  it('keeps an edit made elsewhere during a long upload', async () => {
    const f = await pdf('f.pdf', 'one');
    await engine.sync();
    await putBlob(f.id, new Blob(['two']));
    const { started, end } = slowUpload();
    const run = engine.sync();
    await started();
    server.edit(f.id, { name: 'theirs.pdf', editedAt: LATER });
    end();
    await run;
    await engine.sync();
    expect(remoteRow(f.id).name).toBe('theirs.pdf');
    expect(await remoteText(f.id)).toBe('two');
    expect(await db.items.count()).toBe(1);
    expect(server.files.size).toBe(1);
    await allClean();
  });

  describe('order', () => {
    /** Every state another device could see: live items are in folders that are live too. */
    function watchFolders() {
      const { push } = server.remote;
      const order: string[] = [];
      vi.spyOn(server.remote, 'push').mockImplementation(async (items, user) => {
        const results = [];
        // One by one: the server is free to split a batch.
        for (const item of items) {
          results.push(...(await push([item], user)));
          order.push(remoteRow(item.id).name);
          for (const { name, parentId, trashedAt, deletedAt } of server.rows.values()) {
            if (parentId === null || trashedAt !== null || deletedAt !== null) continue;
            const parent = server.rows.get(parentId);
            const isLive = parent?.trashedAt === null && parent.deletedAt === null;
            if (!isLive) throw new Error(`${name} has no folder after ${order}`);
          }
        }
        return results;
      });
      return order;
    }

    it('sends a folder before a file in it, and a move out of a folder before its end', async () => {
      const old = await folder('old');
      const moved = await pdf('moved.pdf', 'one');
      const gone = await note('gone', 'x', old.id);
      await moveItems([moved.id], old.id);
      await engine.sync();
      const order = watchFolders();

      // The file has new bytes that cannot be uploaded, and must not hold up the rest.
      await putBlob(moved.id, new Blob(['two']));
      await moveItems([moved.id], null);
      await trashItems([old.id]);
      const dir = await folder('dir');
      const inner = await folder('inner', dir.id);
      const added = await pdf('added.pdf', 'x');
      await moveItems([added.id], inner.id);
      const upload = vi.spyOn(server.remote, 'upload').mockImplementation(failed);
      await engine.sync();
      expect([...order].sort()).toEqual(['dir', 'gone', 'inner', 'moved.pdf', 'old']);
      expect(order.indexOf('moved.pdf')).toBeLessThan(order.indexOf('old'));
      expect(order.indexOf('gone')).toBeLessThan(order.indexOf('old'));
      expect(remoteRow(gone.id).trashedAt).not.toBeNull();
      expect(remoteRow(moved.id).parentId).toBeNull();
      expect(await remoteText(moved.id)).toBe('one');

      upload.mockRestore();
      clock += HOUR;
      await engine.sync();
      expect(await remoteText(moved.id)).toBe('two');
      expect(remoteRow(added.id).parentId).toBe(inner.id);
      await allClean();
    });

    it('sends a folder first that a file is moved into while it uploads', async () => {
      const f = await pdf('f.pdf', 'x');
      const order = watchFolders();
      const { spy, started, end } = slowUpload();
      const run = engine.sync();
      await started();
      const dir = await folder('dir');
      await moveItems([f.id], dir.id);
      end();
      expect(await run).toMatchObject({ unfinished: true });
      await engine.sync();
      expect(order).toEqual(['dir', 'f.pdf']);
      expect(spy).toHaveBeenCalledTimes(1);
      await allClean();
    });
  });
});
