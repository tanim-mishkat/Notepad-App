import { resetDrafts } from './draftStore';
import { db, withParentKey, type ItemRow, type SentVersion, type SyncedItem } from './db';
import { fingerprint } from './fingerprint';
import { createItem, getBlob, moveItems } from './items';
import { baseName, extOf } from './kinds';
import { storable } from './text';
import type { Item, NewItem } from './types';

/** Largest file the free Supabase tier accepts. Bigger files stay on this device only. */
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

/** An item as the server has it. */
export type RemoteItem = Omit<Item, 'dirty' | 'blobDirty'> & {
  rev: number;
  blobPath: string | null;
};

/** What a device sends of an item. */
export type OutgoingItem = Omit<RemoteItem, 'rev'>;

/** The parts of an unsynced row needed to plan a push, without its content. */
export type DirtyRow = Pick<
  ItemRow,
  'id' | 'parentKey' | 'trashedAt' | 'deletedAt' | 'blobDirty' | 'size'
>;

export interface ApplyResult {
  applied: number;
  /** Losing versions kept as "(conflict)" items. */
  conflicts: number;
  /** Uploads the server ended up not using; safe to remove. */
  orphans: string[];
}

const isLive = (item: Item) => item.deletedAt === null && item.trashedAt === null;

export async function getMeta<T>(key: string): Promise<T | undefined> {
  return (await db.meta.get(key))?.value as T | undefined;
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  await db.meta.put({ key, value });
}

/** Ties this device's data to one account. False if it already belongs to another. */
export function bindAccount(userId: string, email?: string | null): Promise<boolean> {
  return db.transaction('rw', db.meta, async () => {
    const owner = await getMeta<string>('owner');
    if (owner !== undefined && owner !== userId) return false;
    if (owner === undefined) await setMeta('owner', userId);
    if (email) await setMeta('email', email);
    return true;
  });
}

const isDirty = () => db.items.where('dirty').equals(1);

// New bytes in an otherwise clean row. Over the limit there is nothing to send unless it is raised.
const hasUnsentFile = () =>
  db.items
    .where('blobDirty')
    .equals(1)
    .filter((row) => row.dirty !== 1 && row.size <= MAX_UPLOAD_BYTES);

export async function listDirty(): Promise<DirtyRow[]> {
  const rows: DirtyRow[] = [];
  // One at a time, so the text of all notes is never in memory together.
  for (const unsynced of [isDirty(), hasUnsentFile()]) {
    await unsynced.each(({ id, parentKey, trashedAt, deletedAt, blobDirty, size }) => {
      rows.push({ id, parentKey, trashedAt, deletedAt, blobDirty, size });
    });
  }
  return rows;
}

export const getRow = (id: string): Promise<ItemRow | undefined> => db.items.get(id);

/** For `liveQuery`. `latest` changes when an already dirty row is edited again. */
export async function pendingChanges(): Promise<{ count: number; latest: number }> {
  const count = (await isDirty().count()) + (await hasUnsentFile().count());
  // Keys only: this runs on every save, and must not load the notes.
  const [last] = await db.items
    .where('[dirty+editedAt]')
    .between([1, -Infinity], [1, Infinity])
    .reverse()
    .limit(1)
    .keys();
  return { count, latest: last ? (last as unknown as [number, number])[1] : 0 };
}

/** Items that erasing this device would lose, including files too big to upload. */
export function countNotInCloud(): Promise<number> {
  return isDirty()
    .or('blobDirty')
    .equals(1)
    .filter((row) => row.deletedAt === null)
    .count();
}

/** Of the given server revisions, those this device does not have. */
export async function findNew<T extends { id: string; rev: number }>(changes: T[]): Promise<T[]> {
  const pairs = changes.map(({ id, rev }) => [id, rev]);
  const known = new Set(await db.items.where('[id+rev]').anyOf(pairs).primaryKeys());
  return changes.filter(({ id }) => !known.has(id));
}

function toVersion(item: OutgoingItem): SentVersion {
  const { editedAt, blobPath } = item;
  const contentBase = fingerprint(item.content);
  const stamp = fingerprint(
    JSON.stringify([
      [item.parentId, storable(item.name), item.mime, item.size, contentBase, item.pinned],
      [editedAt, item.trashedAt, item.deletedAt, blobPath],
    ]),
  );
  return { editedAt, blobPath, contentBase, stamp };
}

/** Remembers what is about to be pushed, until the reply arrives. */
export function recordSent(items: OutgoingItem[]): Promise<void> {
  return db.transaction('rw', db.items, async () => {
    for (const item of items) await db.items.update(item.id, { sent: toVersion(item) });
  });
}

/** The row once the server is known to hold `sent`. Anything edited since stays dirty. */
function settle(row: ItemRow, sent: SentVersion): ItemRow {
  const unchanged = row.editedAt === sent.editedAt;
  const uploaded = sent.blobPath !== null && sent.blobPath !== row.blobPath;
  return {
    ...row,
    dirty: unchanged ? 0 : row.dirty,
    blobDirty: unchanged && uploaded ? 0 : row.blobDirty,
    blobPath: sent.blobPath,
    needsBlob: uploaded ? 0 : row.needsBlob,
    contentBase: sent.contentBase,
    sent: null,
  };
}

/** Records versions the server accepted, with the revisions it gave them. */
export function markPushed(pushed: { item: OutgoingItem; rev: number }[]): Promise<void> {
  return db.transaction('rw', db.items, async () => {
    for (const { item, rev } of pushed) {
      const row = await db.items.get(item.id);
      if (row) await db.items.put({ ...settle(row, toVersion(item)), rev });
    }
  });
}

/** The server has no such rows any more: send them, and their files, as new. */
export function markMissing(ids: string[]): Promise<void> {
  return db.transaction('rw', db.items, db.blobs, async () => {
    for (const id of ids) {
      const reupload = (await getBlob(id)) && { blobPath: null, blobDirty: 1 as const };
      await db.items.update(id, { rev: null, contentBase: null, sent: null, ...reupload });
    }
  });
}

interface Merged {
  row: SyncedItem;
  keepBytes: boolean;
  /** The losing version, to be kept as an item of its own. */
  copy?: NewItem;
}

// Without a path, the bytes are only on the device that added a file too big to upload...
const isElsewhere = (remote: RemoteItem) =>
  remote.blobPath === null && remote.size > MAX_UPLOAD_BYTES;

/** The server's version. Local bytes stay only if they are the ones it refers to. */
function adopt(remote: RemoteItem, local?: ItemRow, bytes?: Blob): Merged {
  const exists = remote.deletedAt === null;
  const contentBase = fingerprint(remote.content);
  // ...or the cloud lost them when the item was deleted and then restored: ours replace them.
  if (local && bytes && exists && remote.blobPath === null && !isElsewhere(remote)) {
    const { size, mime } = local;
    const file = { size, mime, blobDirty: 1, needsBlob: 0 } as const;
    return { row: { ...remote, contentBase, dirty: 0, ...file }, keepBytes: true };
  }
  const keepBytes =
    exists && !!bytes && !local?.blobDirty && (local?.blobPath ?? null) === remote.blobPath;
  const row: SyncedItem = {
    ...remote,
    content: exists ? remote.content : null,
    contentBase,
    dirty: 0,
    blobDirty: 0,
    needsBlob: exists && remote.blobPath && !keepBytes ? 1 : 0,
  };
  return { row, keepBytes };
}

const fileFields = ({ size, mime, blobPath, blobDirty, needsBlob }: SyncedItem) => ({
  size,
  mime,
  blobPath,
  blobDirty,
  needsBlob,
});

/** "report.pdf" becomes "report (conflict).pdf", so the copy still opens as its kind. */
function conflictName({ kind, name }: Pick<Item, 'kind' | 'name'>): string {
  const hasExt = kind !== 'note' && /[a-z]/.test(extOf(name));
  const stem = hasExt ? baseName(name) : name;
  return `${stem} (conflict)${name.slice(stem.length)}`;
}

/** Combines a local row with a server revision it has not seen. */
function merge(stored: ItemRow, remote: RemoteItem, bytes?: Blob): Merged {
  let local = stored;
  const { sent } = stored;
  if (sent) {
    const settled = settle(stored, sent);
    // Our own push whose reply was lost: later edits build on it.
    if (sent.stamp === toVersion(remote).stamp) {
      if (!settled.dirty && !settled.blobDirty) return adopt(remote, settled, bytes);
      return { row: { ...settled, rev: remote.rev }, keepBytes: true };
    }
    // The server's file is the one we uploaded, whoever changed the row afterwards.
    if (sent.blobPath && sent.blobPath === remote.blobPath) {
      local = { ...stored, ...fileFields(settled) };
    }
  }

  const theirs = adopt(remote, local, bytes);
  if (!local.dirty && !local.blobDirty) return theirs;
  // An edit elsewhere beats our delete.
  if (local.deletedAt !== null) return theirs;

  const ours = { ...local, rev: remote.rev, contentBase: theirs.row.contentBase, sent: null };
  // Our edit beats their delete. The cloud file went with it, so ours is uploaded again.
  if (remote.deletedAt !== null) {
    const file = { blobPath: null, blobDirty: bytes ? 1 : 0, needsBlob: 0 } as const;
    return { row: { ...ours, ...file, dirty: 1 }, keepBytes: true };
  }

  // Two live edits: the newer one takes the row.
  const localWins = local.dirty === 1 && local.editedAt > remote.editedAt;
  const row = localWins ? ours : theirs.row;
  return local.kind === 'note'
    ? mergeText(row, local, remote, localWins)
    : mergeFile(row, theirs, local, remote, bytes);
}

const copyOf = ({ kind, name, parentId }: SyncedItem) => ({
  kind,
  name: conflictName({ kind, name }),
  parentId,
});

/** Text belongs to the side that changed it, whoever took the row. */
function mergeText(
  row: SyncedItem,
  local: ItemRow,
  remote: RemoteItem,
  localWins: boolean,
): Merged {
  const mine = fingerprint(local.content);
  const theirs = fingerprint(remote.content);
  if (mine === theirs) return { row, keepBytes: false };

  // If theirs is the text we sent last, ours was written after it. Without a base, both changed.
  const base = theirs === local.sent?.contentBase ? theirs : local.contentBase;
  const weChanged = mine !== base;
  const theyChanged = theirs !== base;
  const isConflict = weChanged && theyChanged;
  const keepOurs = isConflict ? localWins : weChanged;

  const [kept, lost] = keepOurs ? [local, remote] : [remote, local];
  const { content, size } = kept;
  return {
    row: { ...row, content, size, dirty: keepOurs ? 1 : row.dirty },
    keepBytes: false,
    copy: isConflict ? { ...copyOf(row), content: lost.content ?? '' } : undefined,
  };
}

/** So do file bytes. If both changed them, theirs become the item's and ours a new item. */
function mergeFile(
  row: SyncedItem,
  theirs: Merged,
  local: ItemRow,
  remote: RemoteItem,
  bytes?: Blob,
): Merged {
  if (!local.blobDirty || !bytes) {
    return { row: { ...row, ...fileFields(theirs.row) }, keepBytes: theirs.keepBytes };
  }
  const unchanged = remote.blobPath === (local.blobPath ?? null);
  if (unchanged || (remote.blobPath === null && !isElsewhere(remote))) {
    const file = { ...fileFields(local), blobPath: remote.blobPath };
    // Too big to upload, but the server must still learn that its file was replaced. Not if it has
    // heard so from another device: two of them would then correct each other for ever.
    const isUntold = local.size > MAX_UPLOAD_BYTES && !isElsewhere(remote);
    return { row: { ...row, ...file, dirty: isUntold ? 1 : row.dirty }, keepBytes: true };
  }
  return {
    row: { ...row, ...fileFields(theirs.row) },
    keepBytes: false,
    copy: { ...copyOf(row), blob: bytes, mime: local.mime ?? undefined },
  };
}

/** Live items no folder path leads to: their folder is gone, or folders contain each other. */
async function findStranded(): Promise<ItemRow[]> {
  const live = await db.items.where('kind').equals('folder').filter(isLive).toArray();
  const folders = new Map(live.map((folder) => [folder.id, folder]));
  // Only visits items outside live folders, so it stays cheap however many notes there are.
  const stranded = await db.items
    .where('parentKey')
    .noneOf(['', ...folders.keys()])
    .filter(isLive)
    .toArray();

  const checked = new Set<string>();
  for (const folder of live) {
    const path: string[] = [];
    let at: ItemRow | undefined = folder;
    while (at && !checked.has(at.id)) {
      const start = path.indexOf(at.id);
      if (start >= 0) {
        // Every device must break the loop at the same folder.
        stranded.push(folders.get(path.slice(start).sort()[0])!);
        break;
      }
      path.push(at.id);
      at = folders.get(at.parentKey);
    }
    path.forEach((id) => checked.add(id));
  }
  return stranded;
}

/**
 * Moves items to the root that would otherwise show in no list. Only once everything on the
 * server is here: until then, a folder that seems missing may just not have arrived yet.
 */
export function rerootStranded(): Promise<number> {
  return db.transaction('rw', db.items, async () => {
    const stranded = await findStranded();
    if (!stranded.length) return 0;
    await moveItems(
      stranded.map((item) => item.id),
      null,
    );
    // Not a user's edit, so it must not outrank one.
    for (const { id, editedAt } of stranded) await db.items.update(id, { editedAt });
    return stranded.length;
  });
}

async function addCopy(copy: NewItem): Promise<void> {
  const parent = copy.parentId ? await db.items.get(copy.parentId) : undefined;
  const inFolder = parent?.kind === 'folder' && isLive(parent);
  await createItem({ ...copy, parentId: inFolder ? parent.id : null });
}

/** Brings server rows into the local database. */
export function applyRemote(rows: RemoteItem[]): Promise<ApplyResult> {
  return db.transaction('rw', db.items, db.blobs, async () => {
    const result: ApplyResult = { applied: 0, conflicts: 0, orphans: [] };
    const copies: NewItem[] = [];

    for (const remote of rows) {
      const local = await db.items.get(remote.id);
      if (local?.rev === remote.rev) continue;
      const bytes = local && (await getBlob(remote.id));
      const { row, keepBytes, copy } = local ? merge(local, remote, bytes) : adopt(remote);
      await db.items.put(withParentKey(row));
      if (bytes && !keepBytes) await db.blobs.delete(row.id);
      if (copy) copies.push(copy);
      if (local?.sent) {
        const used = [null, undefined, remote.blobPath, row.blobPath];
        for (const path of [local.blobPath, local.sent.blobPath]) {
          if (!used.includes(path)) result.orphans.push(path!);
        }
      }
      result.applied++;
    }

    // Last, so the folders among `rows` are here.
    for (const copy of copies) await addCopy(copy);
    result.conflicts = copies.length;
    return result;
  });
}

const awaitsDownload = (row: ItemRow) => row.needsBlob === 1 && !row.blobDirty && !!row.blobPath;

/** Smallest first. */
export async function listNeedingBlob(): Promise<{ id: string; blobPath: string }[]> {
  const rows = await db.items.where('needsBlob').equals(1).filter(awaitsDownload).sortBy('size');
  return rows.map(({ id, blobPath }) => ({ id, blobPath: blobPath! }));
}

/** Cloud path of a file that is not on this device yet. */
export async function getMissingBlobPath(id: string): Promise<string | undefined> {
  const row = await db.items.get(id);
  return row && awaitsDownload(row) ? row.blobPath! : undefined;
}

/** Returns the stored file, or undefined if the row has moved on to other bytes. */
export function storeDownloadedBlob(
  id: string,
  blob: Blob,
  blobPath: string,
): Promise<Blob | undefined> {
  return db.transaction('rw', db.items, db.blobs, async () => {
    const row = await db.items.get(id);
    if (!row || !awaitsDownload(row) || row.blobPath !== blobPath) return undefined;
    // The storage server may report a different type than the file had.
    const file = new Blob([blob], { type: row.mime ?? '' });
    await db.blobs.put({ id, blob: file });
    await db.items.update(id, { needsBlob: 0 });
    return file;
  });
}

export function clearLocalData(): Promise<void> {
  return db.transaction('rw', db.items, db.blobs, db.meta, async () => {
    await Promise.all([db.items.clear(), db.blobs.clear(), db.meta.clear()]);
    resetDrafts();
  });
}
