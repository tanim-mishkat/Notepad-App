// @vitest-environment node
// Three devices edit the same items at random over a bad connection. Afterwards they must
// agree, and hold every text and file that nobody replaced or deleted.
// More seeds: FUZZ_SEEDS=300 FUZZ_START=1 pnpm vitest run src/sync/fuzz
import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import {
  bindAccount,
  createItem,
  db,
  deleteItemsForever,
  emptyTrash,
  getBlob,
  listDirty,
  MAX_UPLOAD_BYTES,
  moveItems,
  putBlob,
  restoreItems,
  trashItems,
  updateItem,
  type BlobRow,
  type ItemRow,
  type MetaRow,
} from '../db';
import { createSyncEngine } from './engine';
import { createFakeRemote } from './fakeRemote';

const SEEDS = Number(import.meta.env.FUZZ_SEEDS ?? 5);
const START = Number(import.meta.env.FUZZ_START ?? 1);
const EPOCH = 1e12;
const HOUR = 3_600_000;
const DEVICES = [0, 1, 2];
// Small, so that folders and their contents are often on different pages.
const PAGE = 7;

interface Device {
  items: ItemRow[];
  blobs: BlobRow[];
  meta: MetaRow[];
}

/** mulberry32: a small seeded random generator. */
function createRandom(seed: number) {
  let state = Math.imul(seed, 2654435761);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createUuids(random: () => number) {
  const hex = () =>
    Math.floor(random() * 65536)
      .toString(16)
      .padStart(4, '0');
  return () => `${hex()}${hex()}-${hex()}-${hex()}-${hex()}-${hex()}${hex()}${hex()}` as const;
}

async function simulate(seed: number) {
  const random = createRandom(seed);
  const chance = (p: number) => random() < p;
  const pick = <T>(values: T[]): T => values[Math.floor(random() * values.length)];
  // Every other seed has wrong clocks, every third one clocks too coarse to tell edits apart.
  const skew = seed % 2 ? [0, 3 * HOUR, -5 * HOUR] : [0, 0, 0];
  const isCoarse = seed % 3 === 0;

  let clock = EPOCH;
  let current = 0;
  let isFlaky = true;
  vi.spyOn(Date, 'now').mockImplementation(() => {
    if (!isCoarse || chance(0.5)) clock++;
    return clock + skew[current];
  });
  vi.spyOn(crypto, 'randomUUID').mockImplementation(createUuids(createRandom(seed + 7777)));

  const log: string[] = [];
  const problems: string[] = [];
  const say = (text: string) => log.push(`${current} ${text}`);

  // What the user wrote and nobody replaced or deleted: value → item.
  const written = new Map<string, string>();
  // Values that never leave their device, because the file is too big to upload.
  const localOnly = new Set<string>();
  // Items deleted by a device that never had their file, so it cannot say what was in it.
  const deletedUnseen = new Set<string>();
  let values = 0;

  const read = async (item: ItemRow) =>
    item.kind === 'note' ? item.content : ((await getBlob(item.id)) ?? null);
  const toText = (value: string | Blob) => (typeof value === 'string' ? value : value.text());

  async function create(kind: 'note' | 'pdf', parentId: string | null) {
    const value = `v${++values}`;
    const body = kind === 'note' ? { content: value } : { blob: new Blob([value]) };
    const item = await createItem({ kind, name: 'n', parentId, ...body });
    written.set(value, item.id);
    say(`create ${kind} ${item.id.slice(0, 4)} ${value}`);
    if (kind === 'pdf') await maybeEnlarge(item.id, value);
  }

  async function replace(id: string) {
    const value = `v${++values}`;
    // The old value has to be the one that is replaced, even in the middle of a run.
    const old = await db.transaction('rw', db.items, db.blobs, async () => {
      const item = (await db.items.get(id))!;
      const before = item.deletedAt === null ? await read(item) : null;
      if (before === null) return null;
      if (item.kind === 'note') await updateItem(id, { content: value });
      else await putBlob(id, new Blob([value]));
      return before;
    });
    if (old === null) return;
    const oldText = await toText(old);
    written.delete(oldText);
    written.set(value, id);
    say(`edit ${id.slice(0, 4)} ${oldText} -> ${value}`);
    if (typeof old !== 'string') await maybeEnlarge(id, value);
  }

  async function maybeEnlarge(id: string, value: string) {
    if (seed % 5 !== 0 || !chance(0.3)) return;
    await db.items.update(id, { size: MAX_UPLOAD_BYTES + 1 });
    localOnly.add(value);
  }

  /** The bytes of a file that is not on this device. */
  function findElsewhere({ id, blobPath, size }: ItemRow): Blob | undefined {
    if (blobPath) return server.files.get(blobPath);
    if (size <= MAX_UPLOAD_BYTES) return undefined;
    return devices.flatMap(({ blobs }) => blobs).find((row) => row.id === id)?.blob;
  }

  async function remove(action: () => Promise<void>) {
    const gone = await db.transaction('rw', db.items, db.blobs, async () => {
      const all = await db.items.toArray();
      const items = all.filter((item) => item.deletedAt === null && item.kind !== 'folder');
      const before = [];
      for (const item of items) before.push({ item, value: await read(item) });
      await action();
      const after = await db.items.bulkGet(items.map((item) => item.id));
      return before.filter((_, i) => after[i]!.deletedAt !== null);
    });
    for (const { item, value } of gone) {
      if (value === null) deletedUnseen.add(item.id);
      // It may be a conflict copy, whose value was written to another item.
      const lost = value ?? findElsewhere(item);
      if (lost !== undefined) written.delete(await toText(lost));
    }
    say(`delete ${gone.map(({ item }) => item.id.slice(0, 4))}`);
  }

  async function act() {
    const all = (await db.items.toArray()).filter((item) => item.deletedAt === null);
    const live = all.filter((item) => item.trashedAt === null);
    const folders = live.filter((item) => item.kind === 'folder').map((item) => item.id);
    const target = pick(live);
    const parentId = pick([null, ...folders]);
    const dice = random();
    try {
      if (dice < 0.15 || !target) await create('note', parentId);
      else if (dice < 0.25) await create('pdf', parentId);
      else if (dice < 0.35) await createItem({ kind: 'folder', name: 'd', parentId });
      else if (dice < 0.6) {
        if (target.kind !== 'folder') await replace(target.id);
      } else if (dice < 0.68) await updateItem(target.id, { name: `r${values}` });
      else if (dice < 0.78) await moveItems([target.id], parentId);
      else if (dice < 0.86) await trashItems([target.id]);
      else if (dice < 0.92) {
        const trashed = pick(all.filter((item) => item.trashedAt !== null));
        if (trashed) await restoreItems([trashed.id]);
      } else if (dice < 0.96) await remove(() => deleteItemsForever([target.id]));
      else await remove(emptyTrash);
    } catch (error) {
      // Impossible moves, and items that a run changed in between.
      if (!/itself|not found/i.test(String(error))) throw error;
    }
  }

  const server = createFakeRemote();
  const { remote } = server;
  const real = { ...remote };
  const fail = (p: number) => {
    if (isFlaky && chance(p)) throw new Error('net');
  };
  const maybeAct = async () => {
    if (isFlaky && chance(0.12)) await act();
  };
  /** The connection may drop before or after the request, and the user goes on meanwhile. */
  async function overBadNetwork<T>(request: () => Promise<T>, before: number, after: number) {
    fail(before);
    await maybeAct();
    const result = await request();
    await maybeAct();
    fail(after);
    return result;
  }
  remote.listChanges = (cursor, limit) =>
    overBadNetwork(() => real.listChanges(cursor, limit), 0.05, 0.05);
  remote.fetch = (ids) => overBadNetwork(() => real.fetch(ids), 0.05, 0.05);
  remote.push = (items, user) => overBadNetwork(() => real.push(items, user), 0.12, 0.2);
  // Transfers take a while, and an edit during one asks for another run.
  let engine = createSyncEngine(remote, 'user-1', PAGE);
  let nextRun: Promise<unknown> | undefined;
  async function takingLong<T>(request: () => Promise<T>) {
    if (isFlaky && chance(0.4)) {
      await act();
      nextRun = engine.sync().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, chance(0.5) ? 0 : 15));
    }
    return request();
  }
  remote.upload = (path, blob) =>
    overBadNetwork(() => takingLong(() => real.upload(path, blob)), 0.08, 0.05);
  remote.download = (path) => overBadNetwork(() => takingLong(() => real.download(path)), 0.15, 0);
  remote.remove = async (paths) => {
    for (const item of server.rows.values()) {
      if (paths.includes(item.blobPath!)) problems.push(`removed a file in use: ${item.id}`);
    }
    await real.remove(paths);
  };
  const putMeta = db.meta.put.bind(db.meta);
  vi.spyOn(db.meta, 'put').mockImplementation(((row: MetaRow) => {
    const isLost = isFlaky && row.key === 'cursor' && chance(0.1);
    return isLost ? Promise.reject(new Error('net')) : putMeta(row);
  }) as typeof db.meta.put);

  const devices: Device[] = DEVICES.map(() => ({ items: [], blobs: [], meta: [] }));
  async function switchTo(index: number) {
    current = index;
    const { items, blobs, meta } = devices[index];
    await db.transaction('rw', db.items, db.blobs, db.meta, async () => {
      await Promise.all([db.items.clear(), db.blobs.clear(), db.meta.clear()]);
      await db.items.bulkPut(items);
      await db.blobs.bulkPut(blobs);
      await db.meta.bulkPut(meta);
    });
    await bindAccount('user-1');
  }
  async function save() {
    const [items, blobs, meta] = await Promise.all([
      db.items.toArray(),
      db.blobs.toArray(),
      db.meta.toArray(),
    ]);
    devices[current] = { items, blobs, meta };
  }

  for (let step = 0; step < 60; step++) {
    await switchTo(pick(DEVICES));
    for (let edits = Math.floor(random() * 4); edits > 0; edits--) await act();
    if (chance(0.7)) {
      say('sync');
      engine = createSyncEngine(remote, 'user-1', PAGE);
      await engine.sync().catch((error: Error) => {
        if (error.message !== 'net') throw error;
        say('failed');
      });
      // One may ask for the next.
      while (nextRun) {
        const run = nextRun;
        nextRun = undefined;
        await run;
      }
    }
    await save();
  }

  // Now everything works and nobody edits.
  isFlaky = false;
  let revisions = 0;
  for (let round = 0; round < 5; round++) {
    const before = revisions;
    for (const device of DEVICES) {
      await switchTo(device);
      await createSyncEngine(remote, 'user-1', PAGE).sync();
      await save();
    }
    revisions = [...server.rows.values()].reduce((sum, { rev }) => sum + rev, 0);
    if (round === 4 && revisions !== before) problems.push('never comes to rest');
  }

  const views: string[] = [];
  const found: Set<string>[] = [];
  for (const device of DEVICES) {
    await switchTo(device);
    const items = (await db.items.toArray()).filter((item) => item.deletedAt === null);
    const byId = new Map(items.map((item) => [item.id, item]));
    const here = new Set<string>();
    const view: unknown[] = [];
    for (const item of items.sort((a, b) => (a.id < b.id ? -1 : 1))) {
      const value = await read(item);
      const text = value === null ? null : await toText(value);
      if (text !== null) here.add(text);
      const shown = text !== null && localOnly.has(text) ? null : text;
      const compared = item.size > MAX_UPLOAD_BYTES ? null : shown;
      view.push([item.id, item.parentId, item.name, item.trashedAt, item.rev, compared]);

      let folder: ItemRow | undefined = item;
      for (let depth = 0; folder?.parentId && depth < 100; depth++) {
        const parent = byId.get(folder.parentId);
        folder = parent?.trashedAt === null ? parent : undefined;
      }
      if (item.trashedAt === null && folder?.parentId !== null) {
        problems.push(`cannot be reached: ${item.id}`);
      }
    }
    if ((await listDirty()).length) problems.push(`device ${device} has unsynced items`);
    views.push(JSON.stringify(view));
    found.push(here);
  }
  if (views.some((view) => view !== views[0])) problems.push('devices differ');
  for (const [value, id] of written) {
    if (deletedUnseen.has(id)) continue;
    const holders = found.filter((here) => here.has(value)).length;
    if (!holders) problems.push(`lost ${value} of ${id}`);
    else if (holders < DEVICES.length && !localOnly.has(value)) {
      problems.push(`${value} of ${id} is only on ${holders} devices`);
    }
  }
  return { problems, log, checked: written.size };
}

afterEach(() => {
  vi.restoreAllMocks();
});

it(
  'converges without losing anything',
  async () => {
    const failed: string[] = [];
    let checked = 0;
    for (let seed = START; seed < START + SEEDS; seed++) {
      const result = await simulate(seed);
      vi.restoreAllMocks();
      checked += result.checked;
      if (result.problems.length) {
        failed.push(`seed ${seed}: ${result.problems.join('; ')}\n${result.log.join('\n')}`);
      }
    }
    // The first history is enough to work with.
    expect(failed.length, failed[0]).toBe(0);
    expect(checked).toBeGreaterThan(SEEDS);
  },
  60_000 + SEEDS * 5_000,
);
