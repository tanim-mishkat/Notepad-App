import {
  applyRemote,
  findNew,
  getBlob,
  getMeta,
  getRow,
  listDirty,
  listNeedingBlob,
  markMissing,
  markPushed,
  MAX_UPLOAD_BYTES,
  recordSent,
  rerootStranded,
  setMeta,
  storeDownloadedBlob,
  type DirtyRow,
  type ItemRow,
  type RemoteItem,
} from '../db';
import { withSyncLock } from './lock';
import { FileError, type Change, type Cursor, type Remote } from './remote';
import { OTHER_ACCOUNT, SESSION_LOST } from './status';
import type { PushItem } from './wire';

const LIST_PAGE = 500;
// Full rows go in small batches: a phone may not have memory for all notes at once.
const BATCH_ROWS = 100;
const BATCH_BYTES = 1_000_000;
const PUSH_ROUNDS = 3;
const DOWNLOADS = 3;
const OVERLAP_MS = 30_000;
const RETRY_LATER_MS = 30 * 60_000;
const FIRST_ID = '00000000-0000-0000-0000-000000000000';

/** What a finished run could not do. */
export interface SyncReport {
  /** The server refused some items or files. */
  itemFailed: boolean;
  /** Files are waiting for room on this device. */
  deviceFull: boolean;
  /** Items kept changing on the server while they were pushed: run again. */
  unfinished: boolean;
}

export interface SyncEngine {
  /** Exchanges everything. Calls made during a run share one follow-up run. */
  sync(): Promise<SyncReport>;
  /** Ends the current run at once, with its requests, and refuses new ones. */
  stop(): void;
}

// Server timestamps can commit slightly out of order, so each run looks back a little.
const rewind = ({ updatedAt }: Cursor): Cursor => ({
  updatedAt: new Date(Date.parse(updatedAt) - OVERLAP_MS).toISOString(),
  id: FIRST_ID,
});

/**
 * Other devices may see any batch before the next one, and move an item out of a folder that
 * is missing or trashed. So folders go up before their contents, and into the trash after.
 */
function pushOrder(rows: DirtyRow[]): DirtyRow[] {
  const waiting = new Map(rows.map((row) => [row.id, row]));
  const parentsFirst: DirtyRow[] = [];
  const visit = (row: DirtyRow) => {
    if (!waiting.delete(row.id)) return;
    const parent = waiting.get(row.parentKey);
    if (parent) visit(parent);
    parentsFirst.push(row);
  };
  rows.forEach(visit);
  const isGone = (row: DirtyRow) => row.trashedAt !== null || row.deletedAt !== null;
  return [...parentsFirst.filter((row) => !isGone(row)), ...parentsFirst.filter(isGone).reverse()];
}

/** Groups of ids whose rows are small enough to fetch together. */
function toBatches(changes: Change[]): string[][] {
  const batches: string[][] = [];
  let bytes = Infinity;
  for (const { id, kind, size } of changes) {
    const weight = kind === 'note' ? size : 0;
    if (bytes + weight > BATCH_BYTES || batches.at(-1)!.length === BATCH_ROWS) {
      batches.push([]);
      bytes = 0;
    }
    batches.at(-1)!.push(id);
    bytes += weight;
  }
  return batches;
}

const toPush = (row: ItemRow, blobPath: string | null): PushItem => ({
  id: row.id,
  parentId: row.parentId,
  kind: row.kind,
  name: row.name,
  mime: row.mime,
  size: row.size,
  content: row.deletedAt === null ? row.content : null,
  pinned: row.pinned,
  createdAt: row.createdAt,
  editedAt: row.editedAt,
  trashedAt: row.trashedAt,
  deletedAt: row.deletedAt,
  blobPath,
  baseRev: row.rev ?? null,
});

/** Versions that failed for their own reasons: left alone until they change, or for a while. */
function createFailures() {
  const failures = new Map<string, { version: string | number; until: number }>();
  return {
    add(id: string, version: string | number) {
      failures.set(id, { version, until: Date.now() + RETRY_LATER_MS });
    },
    has(id: string, version: string | number) {
      const failure = failures.get(id);
      return failure?.version === version && Date.now() < failure.until;
    },
  };
}

export function createSyncEngine(remote: Remote, userId: string, listPage = LIST_PAGE): SyncEngine {
  let running: Promise<SyncReport> | null = null;
  let followUp: Promise<SyncReport> | null = null;
  let deviceFullUntil = 0;
  const refusedItems = createFailures();
  const refusedFiles = createFailures();
  const missingFiles = createFailures();
  const stopping = new AbortController();

  function assertRunning() {
    if (stopping.signal.aborted) throw new Error('Sync stopped');
  }

  async function assertSession() {
    if ((await remote.getUserId()) !== userId) throw new Error(SESSION_LOST);
    assertRunning();
  }

  /** Rejects on `stop()`, so a request that hangs cannot hold the lock. */
  function untilStopped<T>(work: Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const onStop = () => reject(new Error('Sync stopped'));
      stopping.signal.addEventListener('abort', onStop);
      const done = () => stopping.signal.removeEventListener('abort', onStop);
      work.then(resolve, reject).finally(done);
    });
  }

  /** Every request goes through here: never for another user, and never after `stop()`. */
  function ask<T>(request: () => Promise<T>): Promise<T> {
    assertRunning();
    return untilStopped(
      assertSession().then(() => {
        assertRunning();
        return request();
      }),
    );
  }

  /** Unused files only cost space, so failing to remove them is no reason to stop. */
  async function discard(paths: string[]) {
    if (paths.length) await ask(() => remote.remove(paths)).catch(() => undefined);
    assertRunning();
  }

  async function apply(rows: RemoteItem[]) {
    // The session may have ended while the rows were on their way.
    await untilStopped(assertSession());
    const { orphans } = await applyRemote(rows);
    await discard(orphans);
  }

  /** Applies the given rows, then everything new on the server. */
  async function pull(ids: string[] = []) {
    for (let i = 0; i < ids.length; i += BATCH_ROWS) {
      const batch = ids.slice(i, i + BATCH_ROWS);
      const rows = await ask(() => remote.fetch(batch));
      await apply(rows);
      const found = new Set(rows.map((row) => row.id));
      await markMissing(batch.filter((id) => !found.has(id)));
    }

    const stored = await getMeta<Cursor>('cursor');
    let cursor = stored ? rewind(stored) : null;
    let isLast = false;
    while (!isLast) {
      const from = cursor;
      const page = await ask(() => remote.listChanges(from, listPage));
      for (const batch of toBatches(await findNew(page.changes))) {
        await apply(await ask(() => remote.fetch(batch)));
      }
      cursor = page.cursor;
      if (page.changes.length) await setMeta('cursor', cursor);
      isLast = page.changes.length < listPage;
    }
    // Not before: a folder may be on a later page than its contents.
    await untilStopped(assertSession());
    await rerootStranded();
  }

  /** The storage path to push with the row, after uploading its new bytes if it has any. */
  async function uploadBytes(row: ItemRow): Promise<string | null> {
    if (row.deletedAt !== null) return null;
    const current = row.blobPath ?? null;
    if (!row.blobDirty) return current;
    // Better no file on other devices than the previous one under the new size.
    if (row.size > MAX_UPLOAD_BYTES) return null;

    // An earlier run uploaded these bytes but could not push the row.
    const { sent } = row;
    if (sent?.blobPath && sent.blobPath !== current && sent.editedAt === row.editedAt) {
      return sent.blobPath;
    }
    const bytes = await getBlob(row.id);
    if (!bytes) return current;
    const path = `${userId}/${row.id}/${crypto.randomUUID()}`;
    await ask(() => remote.upload(path, bytes));
    await recordSent([toPush(row, path)]);
    return path;
  }

  /** Returns the ids of rows that have changed on the server meanwhile. */
  async function pushBatch(
    batch: { row: ItemRow; item: PushItem }[],
    report: SyncReport,
  ): Promise<string[]> {
    const items = batch.map(({ item }) => item);
    await recordSent(items);
    const results = await ask(() => remote.push(items, userId));
    const byId = new Map(results.map((result) => [result.id, result]));

    const pushed: { item: PushItem; rev: number }[] = [];
    const rejected: string[] = [];
    const unused: string[] = [];
    for (const { row, item } of batch) {
      const result = byId.get(row.id);
      if (result?.applied) {
        pushed.push({ item, rev: result.rev! });
        for (const path of [row.blobPath, row.sent?.blobPath]) {
          if (path && path !== item.blobPath) unused.push(path);
        }
      } else if (result?.error) {
        refusedItems.add(row.id, row.editedAt);
        report.itemFailed = true;
      } else {
        rejected.push(row.id);
      }
    }
    await markPushed(pushed);
    await discard(unused);
    return rejected;
  }

  /** Pushes all local changes, except items the server refused lately. */
  async function push(report: SyncReport): Promise<string[]> {
    const rejected: string[] = [];
    let batch: { row: ItemRow; item: PushItem }[] = [];
    let bytes = 0;
    const flush = async () => {
      if (batch.length) rejected.push(...(await pushBatch(batch, report)));
      batch = [];
      bytes = 0;
    };

    for (const { id } of pushOrder(await listDirty())) {
      const row = await getRow(id);
      if (!row) continue;
      if (refusedItems.has(id, row.editedAt)) {
        report.itemFailed = true;
        continue;
      }
      try {
        batch.push({ row, item: toPush(row, await uploadBytes(row)) });
      } catch (error) {
        if (!(error instanceof FileError)) throw error;
        refusedItems.add(id, row.editedAt);
        report.itemFailed = true;
        continue;
      }
      bytes += row.content?.length ?? 0;
      if (batch.length === BATCH_ROWS || bytes >= BATCH_BYTES) await flush();
    }
    await flush();
    return rejected;
  }

  async function download(report: SyncReport) {
    const queue = await listNeedingBlob();
    if (queue.length && Date.now() < deviceFullUntil) report.deviceFull = true;

    async function worker() {
      // Gives way when another run is requested, so new edits never wait for downloads.
      while (queue.length && !followUp && !report.deviceFull) {
        const { id, blobPath } = queue.shift()!;
        if (refusedFiles.has(id, blobPath)) report.itemFailed = true;
        if (refusedFiles.has(id, blobPath) || missingFiles.has(id, blobPath)) continue;

        let blob: Blob | null;
        try {
          blob = await ask(() => remote.download(blobPath));
        } catch (error) {
          if (!(error instanceof FileError)) throw error;
          refusedFiles.add(id, blobPath);
          report.itemFailed = true;
          continue;
        }
        if (!blob) {
          // Expected when the item has changed since; the next pull has the new path.
          missingFiles.add(id, blobPath);
          continue;
        }
        try {
          await storeDownloadedBlob(id, blob, blobPath);
        } catch {
          // Without room, every run would download the same files again for nothing.
          deviceFullUntil = Date.now() + RETRY_LATER_MS;
          report.deviceFull = true;
        }
      }
    }
    // All workers end before the run does, even if one fails.
    const ends = await Promise.allSettled(Array.from({ length: DOWNLOADS }, worker));
    for (const end of ends) if (end.status === 'rejected') throw end.reason;
  }

  async function run(): Promise<SyncReport> {
    assertRunning();
    if ((await getMeta<string>('owner')) !== userId) throw new Error(OTHER_ACCOUNT);

    const report: SyncReport = { itemFailed: false, deviceFull: false, unfinished: false };
    await pull();
    let rejected: string[] = [];
    for (let round = 0; round < PUSH_ROUNDS; round++) {
      rejected = await push(report);
      if (!rejected.length) break;
      await pull(rejected);
    }
    report.unfinished = rejected.length > 0;
    await download(report);
    return report;
  }

  function sync(): Promise<SyncReport> {
    if (!running) {
      running = withSyncLock(run).finally(() => {
        running = null;
      });
      return running;
    }
    followUp ??= running
      .catch(() => undefined)
      .then(() => {
        followUp = null;
        return sync();
      });
    return followUp;
  }

  return {
    sync,
    stop() {
      stopping.abort();
      remote.close();
    },
  };
}
