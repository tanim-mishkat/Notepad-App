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
const PULL_ROUNDS = 4;
const DOWNLOADS = 3;
const OVERLAP_MS = 30_000;
const RETRY_LATER_MS = 30 * 60_000;
const FIRST_TRANSFER_RETRY_MS = 10_000;
const MAX_TRANSFER_RETRY_MS = 5 * 60_000;
const EXCHANGE_RETRY_MS = 5_000;
const COMPARE_BYTES = 1_000_000;
const FIRST_ID = '00000000-0000-0000-0000-000000000000';

/** What a finished run could not do. */
export interface SyncReport {
  /** The server refused some items or files. */
  itemFailed: boolean;
  /** Files are waiting for room on this device. */
  deviceFull: boolean;
  /** Items kept changing on the server while they were pushed: run again. */
  unfinished: boolean;
  /** When to run again for files that failed to transfer; null if there are none. */
  retryAt: number | null;
}

export interface SyncEngine {
  /** Exchanges everything. Calls made during a run share one follow-up run. */
  sync(): Promise<SyncReport>;
  /** Lets the next run try everything again that would otherwise wait its turn. */
  forgetFailures(): void;
  /** Ends the current run at once, with its requests, and refuses new ones. */
  stop(): void;
}

// Server timestamps can commit slightly out of order, so each run looks back a little.
const rewind = ({ updatedAt }: Cursor): Cursor => ({
  updatedAt: new Date(Date.parse(updatedAt) - OVERLAP_MS).toISOString(),
  id: FIRST_ID,
});

/**
 * Other devices may see any batch before the next one, and they move an item to the root when its
 * folder is missing or trashed. That makes two orders necessary:
 * - a new or restored folder goes up before its contents;
 * - a trashed or deleted folder goes after its contents, which may have been moved out of it.
 * Files that wait for an upload stay out of this. If the server has them, their row is in here,
 * still with the old file. If not, no other device can see them in the wrong place.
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
    clear: () => failures.clear(),
  };
}

/** Transfers cut off by the network: each waits longer after every failure. */
function createRetries() {
  const retries = new Map<string, { failures: number; at: number }>();
  return {
    add(key: string): number {
      const failures = (retries.get(key)?.failures ?? 0) + 1;
      const wait = Math.min(FIRST_TRANSFER_RETRY_MS * 2 ** (failures - 1), MAX_TRANSFER_RETRY_MS);
      const at = Date.now() + wait;
      retries.set(key, { failures, at });
      return at;
    },
    /** When to try again, if that is still to come. */
    pending(key: string): number | undefined {
      const at = retries.get(key)?.at;
      return at !== undefined && Date.now() < at ? at : undefined;
    },
    remove: (key: string) => void retries.delete(key),
    clear: () => retries.clear(),
  };
}

/** Bytes an earlier run uploaded for this very version, without getting to push the row. */
function uploadedPath({ sent, blobPath, editedAt }: ItemRow): string | null {
  const isUnused = !!sent?.blobPath && sent.blobPath !== (blobPath ?? null);
  return isUnused && sent.editedAt === editedAt ? sent.blobPath : null;
}

const needsUpload = (row: ItemRow) =>
  row.deletedAt === null &&
  row.blobDirty === 1 &&
  row.size <= MAX_UPLOAD_BYTES &&
  uploadedPath(row) === null;

/** The path to push with a row as it is. */
function currentPath(row: ItemRow): string | null {
  if (row.deletedAt !== null) return null;
  // Better no file on other devices than the previous one under the new size.
  if (row.blobDirty && row.size > MAX_UPLOAD_BYTES) return null;
  return uploadedPath(row) ?? row.blobPath ?? null;
}

async function isSameFile(a: Blob, b: Blob | undefined): Promise<boolean> {
  if (a.size !== b?.size) return false;
  for (let at = 0; at < a.size; at += COMPARE_BYTES) {
    const parts = [a, b].map((blob) => blob.slice(at, at + COMPARE_BYTES).arrayBuffer());
    const [left, right] = (await Promise.all(parts)).map((part) => new Uint8Array(part));
    if (left.some((byte, i) => byte !== right[i])) return false;
  }
  return true;
}

export function createSyncEngine(remote: Remote, userId: string, listPage = LIST_PAGE): SyncEngine {
  let running: Promise<SyncReport> | null = null;
  let followUp: Promise<SyncReport> | null = null;
  // Set by `sync()` during a run, for edits that must not wait until its files are through.
  let isRequested = false;
  let wake = () => {};
  let turn: Promise<unknown> = Promise.resolve();
  let deviceFullUntil = 0;
  const refusedItems = createFailures();
  const refusedFiles = createFailures();
  const missingFiles = createFailures();
  const retries = createRetries();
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

    // Rows are fetched after they are listed, so one may already be in a folder too new for that
    // list. Only when a list has nothing new is a missing folder really missing.
    for (let round = 0; round < PULL_ROUNDS; round++) {
      if (await pullChanges()) continue;
      await untilStopped(assertSession());
      await rerootStranded();
      return;
    }
    // Others are busy editing: the next run gets to it.
  }

  /** Applies what is listed as changed. False if there was nothing new. */
  async function pullChanges(): Promise<boolean> {
    const stored = await getMeta<Cursor>('cursor');
    let cursor = stored ? rewind(stored) : null;
    let hasNew = false;
    let isLast = false;
    while (!isLast) {
      const from = cursor;
      const page = await ask(() => remote.listChanges(from, listPage));
      const changes = await findNew(page.changes);
      for (const batch of toBatches(changes)) await apply(await ask(() => remote.fetch(batch)));
      if (changes.length) hasNew = true;
      cursor = page.cursor;
      if (page.changes.length) await setMeta('cursor', cursor);
      isLast = page.changes.length < listPage;
    }
    return hasNew;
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

  /** Pushes all changes that need no upload, except items the server refused lately. */
  async function pushRows(report: SyncReport): Promise<string[]> {
    const rejected: string[] = [];
    let batch: { row: ItemRow; item: PushItem }[] = [];
    let bytes = 0;
    const flush = async () => {
      if (batch.length) rejected.push(...(await pushBatch(batch, report)));
      batch = [];
      bytes = 0;
    };

    for (const { id, parentKey } of pushOrder(await listDirty())) {
      const row = await getRow(id);
      // Moved since the order was made: that edit brings on a run of its own.
      if (!row || row.parentKey !== parentKey) continue;
      // A new file goes with its bytes; one the cloud has can be renamed or moved before that.
      const isKnown = row.dirty === 1 && row.rev != null && !!row.blobPath;
      if (needsUpload(row) && !isKnown) continue;
      if (refusedItems.has(id, row.editedAt)) {
        report.itemFailed = true;
        continue;
      }
      batch.push({ row, item: toPush(row, currentPath(row)) });
      bytes += row.content?.length ?? 0;
      if (batch.length === BATCH_ROWS || bytes >= BATCH_BYTES) await flush();
    }
    await flush();
    return rejected;
  }

  /** Everything but file bytes, in both directions. */
  async function exchange(report: SyncReport) {
    await pull();
    for (let round = 0; round < PUSH_ROUNDS; round++) {
      const rejected = await pushRows(report);
      if (!rejected.length) return;
      await pull(rejected);
    }
    report.unfinished = true;
  }

  /** Only one of these at a time works on the rows, while transfers go on beside them. */
  function inTurn<T>(task: () => Promise<T>): Promise<T> {
    const result = turn.then(task);
    turn = result.catch(() => undefined);
    return result;
  }

  function waitToRetry(at: number, report: SyncReport) {
    report.retryAt = Math.min(report.retryAt ?? Infinity, at);
  }

  /**
   * Uploads or downloads one file. A failure only concerns this file: undefined, and it is tried
   * again later. Only a stop or a lost session ends the run.
   */
  async function transfer<T>(
    key: string,
    request: () => Promise<T>,
    report: SyncReport,
    onRefused: () => void,
  ): Promise<T | undefined> {
    try {
      const result = await ask(request);
      retries.remove(key);
      return result;
    } catch (error) {
      assertRunning();
      if (error instanceof Error && error.message === SESSION_LOST) throw error;
      if (error instanceof FileError) {
        onRefused();
        report.itemFailed = true;
      } else {
        waitToRetry(retries.add(key), report);
      }
      return undefined;
    }
  }

  /** Uploads a file and pushes its row. False if it was not its turn. */
  async function uploadFile(id: string, report: SyncReport): Promise<boolean> {
    const row = await getRow(id);
    if (!row || !needsUpload(row)) return false;
    if (refusedItems.has(id, row.editedAt) || refusedFiles.has(id, row.editedAt)) {
      report.itemFailed = true;
      return false;
    }
    const retryAt = retries.pending(id);
    if (retryAt !== undefined) {
      waitToRetry(retryAt, report);
      return false;
    }

    const bytes = await getBlob(id);
    if (!bytes) return false;
    const path = `${userId}/${id}/${crypto.randomUUID()}`;
    const send = () => remote.upload(path, bytes).then(() => true);
    const isSent = await transfer(id, send, report, () => refusedFiles.add(id, row.editedAt));
    if (isSent) await inTurn(() => pushUploaded(row, bytes, path, report));
    return true;
  }

  async function pushUploaded(before: ItemRow, bytes: Blob, path: string, report: SyncReport) {
    const { id } = before;
    // The item may have been edited meanwhile, here or elsewhere.
    const row = await getRow(id);
    const isCurrent =
      row &&
      needsUpload(row) &&
      (row.editedAt === before.editedAt || (await isSameFile(bytes, await getBlob(id))));
    if (!isCurrent) {
      report.unfinished = true;
      return discard([path]);
    }
    const item = toPush(row, path);
    await recordSent([item]);

    // Moved into a folder the server does not know as it is now: they go up together, in order.
    const folder = row.parentId ? await getRow(row.parentId) : undefined;
    if (folder?.dirty && !refusedItems.has(folder.id, folder.editedAt)) {
      report.unfinished = true;
      return;
    }
    const rejected = await pushBatch([{ row, item }], report);
    if (!rejected.length) return;
    await pull(rejected);
    report.unfinished = true;
  }

  async function upload(report: SyncReport) {
    const files = (await listDirty()).filter((row) => row.blobDirty && row.deletedAt === null);
    for (const { id } of files.sort((a, b) => a.size - b.size)) {
      // Gives way after each file, so that a new one need not wait for all the others.
      if ((await uploadFile(id, report)) && followUp) return;
    }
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

        const retryAt = retries.pending(blobPath);
        if (retryAt !== undefined) {
          waitToRetry(retryAt, report);
          continue;
        }
        const request = () => remote.download(blobPath);
        const blob = await transfer(blobPath, request, report, () =>
          refusedFiles.add(id, blobPath),
        );
        if (blob === undefined) continue;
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

    const report: SyncReport = {
      itemFailed: false,
      deviceFull: false,
      unfinished: false,
      retryAt: null,
    };
    isRequested = false;
    await inTurn(() => exchange(report));

    let isDone = false;
    const transfers = upload(report)
      .then(() => download(report))
      .finally(() => {
        isDone = true;
        wake();
      });
    // Handled below, where the loop may get to it late.
    transfers.catch(() => undefined);

    // A large file can take many minutes, which new edits must not wait for.
    let failure: { error: unknown } | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const request = () => {
      isRequested = true;
      wake();
    };
    while (!isDone) {
      if (!isRequested) {
        await new Promise<void>((resolve) => (wake = resolve));
        continue;
      }
      isRequested = false;
      clearTimeout(timer);
      try {
        await inTurn(() => exchange(report));
        failure = null;
      } catch (error) {
        failure = { error };
        timer = setTimeout(request, EXCHANGE_RETRY_MS);
      }
    }
    clearTimeout(timer);
    await transfers;
    if (failure) throw failure.error;
    return report;
  }

  function sync(): Promise<SyncReport> {
    if (!running) {
      running = withSyncLock(run).finally(() => {
        running = null;
      });
      return running;
    }
    isRequested = true;
    wake();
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
    forgetFailures() {
      for (const waiting of [refusedItems, refusedFiles, missingFiles, retries]) waiting.clear();
    },
    stop() {
      stopping.abort();
      remote.close();
    },
  };
}
