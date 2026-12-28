import { db, withParentKey, type ItemRow, type SyncedItem } from './db';
import { clearDraftsOf } from './draftStore';
import { baseName, extOf, kindFromFile } from './kinds';
import { decodeText } from './text';
import type { Item, ItemPatch, Kind, NewItem, SortKey } from './types';

const exists = (item: Item) => item.deletedAt == null;
const isLive = (item: Item) => exists(item) && item.trashedAt == null;
const textSize = (text: string) => new TextEncoder().encode(text).length;
/** `editedAt` also tells versions of an item apart, so every edit must raise it. */
const touched = ({ editedAt }: Item) => ({
  editedAt: Math.max(Date.now(), editedAt + 1),
  dirty: 1 as const,
});

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const byName = (a: Item, b: Item) => collator.compare(a.name, b.name);
const byEdited = (a: Item, b: Item) => b.editedAt - a.editedAt;
const byPinned = (a: Item, b: Item) => Number(b.pinned) - Number(a.pinned);
const SORTERS: Record<SortKey, (a: Item, b: Item) => number> = {
  name: byName,
  edited: byEdited,
  size: (a, b) => b.size - a.size,
  kind: (a, b) => a.kind.localeCompare(b.kind),
};

const inFolder = (parentId: string | null) => db.items.where('parentKey').equals(parentId ?? '');

/** The given items and everything under them, parents first. `include` prunes whole branches. */
async function withDescendants(
  ids: string[],
  include: (item: Item, parent?: Item) => boolean = exists,
): Promise<Item[]> {
  const found = new Map<string, Item>();
  let level = (await db.items.bulkGet(ids)).filter(
    (item): item is ItemRow => !!item && include(item),
  );
  while (level.length) {
    for (const item of level) found.set(item.id, item);
    const folders = level.filter((item) => item.kind === 'folder').map((item) => item.id);
    const children = await db.items.where('parentKey').anyOf(folders).toArray();
    level = children.filter(
      (item) => !found.has(item.id) && include(item, found.get(item.parentKey)),
    );
  }
  return [...found.values()];
}

function splitName(name: string, kind: Kind): [stem: string, ext: string] {
  // Folders have no extension, and neither does a name like "Draft 1.5".
  if (kind === 'folder' || !/[a-z]/.test(extOf(name))) return [name, ''];
  const stem = baseName(name);
  return [stem, name.slice(stem.length)];
}

/** Lower-cased names of the live items in a folder. */
async function takenNames(parentId: string | null, selfId?: string): Promise<Set<string>> {
  const siblings = await inFolder(parentId).toArray();
  return new Set(
    siblings
      .filter((item) => isLive(item) && item.id !== selfId)
      .map((item) => item.name.toLowerCase()),
  );
}

/** `name`, suffixed " 2", " 3"… until it is not in `taken`; the result is added to it. */
function claimName(taken: Set<string>, name: string, kind: Kind): string {
  const [stem, ext] = splitName(name, kind);
  let candidate = name;
  for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = `${stem} ${n}${ext}`;
  taken.add(candidate.toLowerCase());
  return candidate;
}

async function requireItem(id: string): Promise<Item> {
  const item = await getItem(id);
  if (!item) throw new Error('Item not found');
  return item;
}

async function assertCanMove(ids: string[], parentId: string | null): Promise<void> {
  if (parentId === null) return;
  const path = await getPath(parentId);
  if (path.some((item) => ids.includes(item.id))) {
    throw new Error('Cannot move a folder into itself');
  }
  const target = path[path.length - 1];
  if (!target || target.kind !== 'folder' || !isLive(target)) throw new Error('Folder not found');
}

export function createItem(input: NewItem): Promise<Item> {
  return insertItem(input);
}

/** `taken` lets a bulk caller read the folder's names only once. */
async function insertItem(
  input: NewItem,
  taken?: Set<string>,
  id: string = crypto.randomUUID(),
): Promise<Item> {
  const { kind, parentId = null, blob } = input;
  const strayContent = input.content !== undefined && kind !== 'note';
  const strayBlob = blob && (kind === 'note' || kind === 'folder');
  if (strayContent || strayBlob) throw new Error('Invalid item');
  const content = kind === 'note' ? (input.content ?? '') : null;

  return db.transaction('rw', db.items, db.blobs, async () => {
    await assertCanMove([], parentId);
    const now = Date.now();
    const name = input.name?.trim() || 'Untitled';
    const item = withParentKey<Item>({
      id,
      parentId,
      kind,
      name: claimName(taken ?? (await takenNames(parentId)), name, kind),
      mime: input.mime ?? (blob?.type || null),
      size: blob?.size ?? textSize(content ?? ''),
      content,
      pinned: false,
      createdAt: now,
      editedAt: now,
      trashedAt: null,
      deletedAt: null,
      dirty: 1,
      blobDirty: blob ? 1 : 0,
    });
    await db.items.add(item);
    if (blob) await db.blobs.add({ id: item.id, blob });
    return item;
  });
}

export async function getItem(id: string): Promise<Item | undefined> {
  const item = await db.items.get(id);
  return item && exists(item) ? item : undefined;
}

export function updateItem(id: string, patch: ItemPatch): Promise<void> {
  return db.transaction('rw', db.items, async () => {
    const item = await requireItem(id);
    const changes: Partial<Item> = touched(item);

    if (patch.pinned !== undefined) changes.pinned = patch.pinned;
    if (patch.content !== undefined && item.kind === 'note') {
      changes.content = patch.content ?? '';
      changes.size = textSize(changes.content);
    }

    const parentId = patch.parentId === undefined ? item.parentId : patch.parentId;
    const moved = parentId !== item.parentId;
    if (moved) await assertCanMove([id], parentId);
    if (patch.name !== undefined || moved) {
      const name = patch.name === undefined ? item.name : patch.name.trim();
      if (!name) throw new Error('Name is required');
      changes.name = claimName(await takenNames(parentId, id), name, item.kind);
    }
    await db.items.update(id, moved ? withParentKey({ ...changes, parentId }) : changes);
  });
}

/**
 * A new note in `parentId`, or at the root when that folder is not live.
 * With `id`, the note is created once: a second call returns what is there, even deleted.
 */
export function keepNote(
  name: string,
  parentId: string | null,
  content: string,
  id?: string,
): Promise<Item> {
  return db.transaction('rw', db.items, db.blobs, async () => {
    const existing = id === undefined ? undefined : await db.items.get(id);
    if (existing) return existing;
    const parent = parentId === null ? undefined : await db.items.get(parentId);
    const live = parent && parent.kind === 'folder' && isLive(parent);
    const input: NewItem = { kind: 'note', name, parentId: live ? parentId : null, content };
    return insertItem(input, undefined, id);
  });
}

/**
 * Saves note text that was typed against `base`. If the stored text is something
 * else (another tab, or sync), that version is first kept as a "(conflict)" note,
 * in the same transaction, so neither version can be lost.
 */
export function saveNoteContent(
  id: string,
  content: string,
  base: string,
): Promise<{ conflict: boolean }> {
  return db.transaction('rw', db.items, db.blobs, async () => {
    const item = await requireItem(id);
    if (item.kind !== 'note') throw new Error('Invalid item');
    const theirs = item.content ?? '';
    const conflict = theirs !== base && theirs !== content && theirs.trim() !== '';
    if (conflict) await keepNote(`${item.name} (conflict)`, item.parentId, theirs);
    if (theirs !== content) {
      await db.items.update(id, { ...touched(item), content, size: textSize(content) });
    }
    return { conflict };
  });
}

export async function moveItems(ids: string[], parentId: string | null): Promise<void> {
  if (!ids.length) return;
  return db.transaction('rw', db.items, async () => {
    await assertCanMove(ids, parentId);
    const taken = await takenNames(parentId);
    for (const id of ids) {
      const item = await getItem(id);
      if (!item || item.parentId === parentId) continue;
      const name = claimName(taken, item.name, item.kind);
      await db.items.update(id, withParentKey({ ...touched(item), parentId, name }));
    }
  });
}

export function duplicateItem(id: string): Promise<Item> {
  return db.transaction('rw', db.items, db.blobs, async () => {
    const source = await requireItem(id);
    // Never put a live copy inside a trashed or missing folder.
    const parent = source.parentId === null ? undefined : await getItem(source.parentId);
    const parentId = parent?.kind === 'folder' && isLive(parent) ? parent.id : null;
    const [stem, ext] = splitName(source.name, source.kind);
    const name = claimName(await takenNames(parentId), `${stem} copy${ext}`, source.kind);

    // Live contents, plus whatever was trashed together with a trashed source.
    const tree = await withDescendants(
      [id],
      (item) => exists(item) && (item.trashedAt == null || item.trashedAt === source.trashedAt),
    );
    const newIds = new Map(tree.map((item) => [item.id, crypto.randomUUID()]));
    const rows = await db.blobs.bulkGet(tree.map((item) => item.id));
    // Bytes still in the cloud, or on the device that added a file too big to upload.
    const isAbsent = (item: ItemRow, i: number) =>
      !rows[i] && (item.needsBlob === 1 || (item.content === null && item.size > 0));
    if ((tree as ItemRow[]).some(isAbsent)) throw new Error('File not downloaded yet');
    const now = Date.now();
    const copies = tree.map((item, i) => {
      const isRoot = item.id === id;
      return withParentKey<SyncedItem>({
        ...item,
        id: newIds.get(item.id)!,
        parentId: isRoot ? parentId : newIds.get(item.parentId!)!,
        name: isRoot ? name : item.name,
        createdAt: now,
        editedAt: now,
        trashedAt: null,
        dirty: 1,
        blobDirty: rows[i] ? 1 : 0,
        rev: null,
        blobPath: null,
        needsBlob: 0,
        contentBase: null,
        sent: null,
      });
    });
    await db.items.bulkAdd(copies);
    await db.blobs.bulkAdd(
      rows.flatMap((row, i) => (row ? [{ id: copies[i].id, blob: row.blob }] : [])),
    );
    return copies[0];
  });
}

export function trashItems(ids: string[]): Promise<void> {
  return db.transaction('rw', db.items, async () => {
    // Anything trashed earlier keeps its own timestamp, and stays trashed on restore.
    const found = (await withDescendants(ids, isLive)).map((item) => item.id);
    const trashedAt = Date.now();
    await db.items
      .where('id')
      .anyOf(found)
      .modify((item) => void Object.assign(item, touched(item), { trashedAt }));
  });
}

export function restoreItems(ids: string[]): Promise<void> {
  return db.transaction('rw', db.items, async () => {
    // A folder brings back only what was trashed with it.
    const items = await withDescendants(
      ids,
      (item, parent) =>
        exists(item) && item.trashedAt != null && (!parent || item.trashedAt === parent.trashedAt),
    );
    const restoring = new Set(items.map((item) => item.id));
    const folders = new Map<string | null, Set<string>>();

    for (const item of items) {
      let { parentId } = item;
      if (parentId !== null && !restoring.has(parentId)) {
        const parent = await getItem(parentId);
        if (!parent || !isLive(parent)) parentId = null;
      }
      let taken = folders.get(parentId);
      if (!taken) folders.set(parentId, (taken = await takenNames(parentId)));
      const name = claimName(taken, item.name, item.kind);
      await db.items.update(
        item.id,
        withParentKey({ ...touched(item), trashedAt: null, parentId, name }),
      );
    }
  });
}

export function deleteItemsForever(ids: string[]): Promise<void> {
  return db.transaction('rw', db.items, db.blobs, async () => {
    // A live item in a trashed folder came in through sync, which will move it out.
    const goes = (item: Item, parent?: Item) =>
      exists(item) && (item.trashedAt != null || parent?.trashedAt == null);
    const found = (await withDescendants(ids, goes)).map((item) => item.id);
    const gone = { deletedAt: Date.now(), content: null, blobDirty: 0, needsBlob: 0 } as const;
    await db.items
      .where('id')
      .anyOf(found)
      // `blobPath` stays: sync needs it to remove the cloud copy.
      .modify((item) => void Object.assign(item, touched(item), gone));
    await db.blobs.bulkDelete(found);
    // The user chose to destroy these; unsaved text for them goes too.
    clearDraftsOf(found);
  });
}

export function emptyTrash(): Promise<void> {
  // One transaction, so a restore cannot slip in between the read and the delete.
  return db.transaction('rw', db.items, db.blobs, async () => {
    await deleteItemsForever(await db.items.where('trashedAt').above(0).primaryKeys());
  });
}

/** Only ids still in the trash, so one restored meanwhile is kept. */
export function deleteTrashedForever(ids: string[]): Promise<void> {
  return db.transaction('rw', db.items, db.blobs, async () => {
    const trashed = await db.items.where('trashedAt').above(0).primaryKeys();
    const wanted = new Set(ids);
    await deleteItemsForever(trashed.filter((id) => wanted.has(id)));
  });
}

export async function getBlob(id: string): Promise<Blob | undefined> {
  return (await db.blobs.get(id))?.blob;
}

export function putBlob(id: string, blob: Blob, mime?: string): Promise<void> {
  return db.transaction('rw', db.items, db.blobs, async () => {
    const item = await requireItem(id);
    await db.blobs.put({ id, blob });
    await db.items.update(id, {
      ...touched(item),
      size: blob.size,
      mime: mime ?? (blob.type || item.mime),
      blobDirty: 1,
    });
  });
}

export async function listChildren(
  parentId: string | null,
  sort: SortKey = 'name',
): Promise<Item[]> {
  const items = await inFolder(parentId).toArray();
  return items
    .filter(isLive)
    .sort(
      (a, b) =>
        Number(b.kind === 'folder') - Number(a.kind === 'folder') ||
        byPinned(a, b) ||
        SORTERS[sort](a, b) ||
        byName(a, b),
    );
}

export function listRecent(limit = 20): Promise<Item[]> {
  return db.items
    .orderBy('editedAt')
    .reverse()
    .filter((item) => isLive(item) && item.kind !== 'folder')
    .limit(limit)
    .toArray();
}

export async function listByKind(kind: Kind): Promise<Item[]> {
  const items = await db.items.where('kind').equals(kind).filter(isLive).toArray();
  return items.sort((a, b) => byPinned(a, b) || byEdited(a, b));
}

export async function listTrash(): Promise<Item[]> {
  const trashed = await db.items.where('trashedAt').above(0).filter(exists).toArray();
  const ids = new Set(trashed.map((item) => item.id));
  return trashed
    .filter((item) => item.parentId === null || !ids.has(item.parentId))
    .sort((a, b) => b.trashedAt! - a.trashedAt!);
}

export async function countByKind(): Promise<Record<Kind, number>> {
  const counts: Record<Kind, number> = {
    folder: 0,
    note: 0,
    doc: 0,
    sheet: 0,
    pdf: 0,
    image: 0,
    file: 0,
  };
  for (const item of await db.items.toArray()) {
    if (isLive(item)) counts[item.kind]++;
  }
  return counts;
}

export async function searchItems(query: string, limit = 50): Promise<Item[]> {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];

  const matches = (text: string | null) => !!text && text.toLowerCase().includes(needle);
  const named: Item[] = [];
  const inContent: Item[] = [];
  for (const item of (await db.items.toArray()).filter(isLive).sort(byEdited)) {
    if (matches(item.name)) named.push(item);
    else if (matches(item.content)) inContent.push(item);
  }
  return [...named, ...inContent].slice(0, limit);
}

export async function getPath(id: string | null): Promise<Item[]> {
  const path: Item[] = [];
  const seen = new Set<string>();
  // `seen` guards against parent cycles.
  while (id !== null && !seen.has(id)) {
    seen.add(id);
    const item = await getItem(id);
    if (!item) break;
    path.unshift(item);
    id = item.parentId;
  }
  return path;
}

/** One bad file does not stop the rest; it is returned in `failed` with its error. */
export async function importFiles(
  files: File[],
  parentId: string | null = null,
): Promise<{ created: Item[]; failed: { name: string; error: unknown }[] }> {
  await assertCanMove([], parentId);
  const created: Item[] = [];
  const failed: { name: string; error: unknown }[] = [];
  const taken = await takenNames(parentId);
  for (const file of files) {
    try {
      const kind = kindFromFile(file.name, file.type);
      // Text recognised only by MIME keeps its full name.
      const name =
        kind === 'note' && kindFromFile(file.name) === 'note' ? baseName(file.name) : file.name;
      const input: NewItem =
        kind === 'note'
          ? { kind, name, parentId, content: decodeText(await file.arrayBuffer()) }
          : { kind, name, parentId, blob: file };
      created.push(await insertItem(input, taken));
    } catch (error) {
      failed.push({ name: file.name, error });
    }
  }
  return { created, failed };
}
