// Loads supabase-js: import this module with `import()` only. `config` and `status` are light.
import { liveQuery, type Subscription } from 'dexie';
import {
  bindAccount,
  clearLocalData,
  getBlob,
  getMeta,
  getMissingBlobPath,
  pendingChanges,
  setMeta,
  storeDownloadedBlob,
} from '../db';
import { getAccount, getRedirectResult, onAuthChange, type Account } from './auth';
import { openConnection } from './client';
import { isSyncConfigured } from './config';
import { createSyncEngine, type SyncEngine, type SyncReport } from './engine';
import { withSyncLock } from './lock';
import { createRemote, type Remote } from './remote';
import {
  DEVICE_FULL,
  FILES_WAITING,
  ITEM_FAILED,
  OTHER_ACCOUNT,
  SESSION_LOST,
  setSyncStatus,
  useSyncStatus,
} from './status';

export { signInWithEmail, signInWithGoogle, signOut, verifyEmailCode } from './auth';

const CHANGE_DELAY_MS = 2_000;
const INTERVAL_MS = 5 * 60_000;
const FIRST_RETRY_MS = 5_000;
const CONNECT_MS = 10_000;

let active: { engine: SyncEngine; remote: Remote } | null = null;
let connect: ((account: Account | null) => Promise<void>) | null = null;
let retryNow: (() => void) | null = null;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Keeps this device in sync until the returned function is called. */
export function startSync(): () => void {
  if (!isSyncConfigured) return () => undefined;

  let accountId: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: Subscription | undefined;
  let failures = 0;
  let turn = 0;

  function schedule(ms: number) {
    clearTimeout(timer);
    timer = setTimeout(() => void run(), ms);
  }

  function showResult({ unfinished, deviceFull, itemFailed, retryAt }: SyncReport) {
    // Lost while files were on their way, which does not end a run.
    if (!navigator.onLine) {
      setSyncStatus({ state: 'offline' });
      return;
    }
    if (unfinished) {
      schedule(CHANGE_DELAY_MS);
      return;
    }
    const error = deviceFull ? DEVICE_FULL : itemFailed ? ITEM_FAILED : null;
    setSyncStatus({
      state: error ? 'error' : 'synced',
      error: error ?? (retryAt === null ? null : FILES_WAITING),
      lastSyncedAt: Date.now(),
    });
    if (retryAt !== null) schedule(Math.max(retryAt - Date.now(), CHANGE_DELAY_MS));
  }

  async function run() {
    clearTimeout(timer);
    const current = active;
    if (!current) return;
    if (!navigator.onLine) {
      setSyncStatus({ state: 'offline' });
      return;
    }
    const thisTurn = ++turn;
    // A later call, or a change of account, decides the status instead.
    const isOutdated = () => active !== current || turn !== thisTurn;
    setSyncStatus({ state: 'syncing' });
    try {
      const report = await current.engine.sync();
      if (isOutdated()) return;
      failures = 0;
      showResult(report);
    } catch (error) {
      if (isOutdated()) return;
      setSyncStatus({ state: navigator.onLine ? 'error' : 'offline', error: messageOf(error) });
      schedule(Math.min(FIRST_RETRY_MS * 2 ** failures++, INTERVAL_MS));
    }
  }

  function watchChanges(): Subscription {
    let seen = { count: 0, latest: 0 };
    return liveQuery(pendingChanges).subscribe((now) => {
      setSyncStatus({ pending: now.count });
      // Not for items that have just been synced, which would interrupt the files after them.
      const isEdited = now.count > seen.count || now.latest > seen.latest;
      // After a failure the retry timer decides.
      if (isEdited && !failures) schedule(CHANGE_DELAY_MS);
      seen = now;
    });
  }

  function disconnect() {
    clearTimeout(timer);
    pending?.unsubscribe();
    active?.engine.stop();
    active = null;
    accountId = null;
    failures = 0;
  }

  async function connectTo(account: Account | null) {
    // Token refreshes repeat the same account.
    if (account && account.id === accountId) return;
    disconnect();
    if (!account) {
      setSyncStatus({ state: 'signed-out', pending: 0, email: null, error: null });
      await setMeta('email', null).catch(() => undefined);
      return;
    }
    accountId = account.id;
    let isBound: boolean;
    try {
      isBound = await bindAccount(account.id, account.email);
    } catch (error) {
      if (accountId !== account.id) return;
      // Forgotten, so that the next wake-up tries again.
      accountId = null;
      setSyncStatus({ state: 'error', error: messageOf(error) });
      return;
    }
    if (accountId !== account.id) return;
    setSyncStatus({ email: account.email, error: null });
    if (!isBound) {
      setSyncStatus({ state: 'error', error: OTHER_ACCOUNT });
      return;
    }
    const remote = createRemote(openConnection(account.id));
    active = { remote, engine: createSyncEngine(remote, account.id) };
    pending = watchChanges();
    await run();
  }

  /** For someone who is signed in as far as this device knows, but cannot be connected. */
  async function showOffline() {
    const email = await getMeta<string | null>('email').catch(() => null);
    if (!accountId && connect === connectTo) {
      setSyncStatus({ state: 'offline', email: email ?? null });
    }
  }

  async function reconnect() {
    let account: Account | null;
    try {
      account = await getAccount();
    } catch {
      // Still signed in, but an expired session cannot be renewed without the server.
      await showOffline();
      return;
    }
    await connectTo(account);
  }

  const wake = () => {
    if (active) void run();
    else if (!accountId && navigator.onLine) void reconnect();
  };
  const onOffline = () => {
    if (active) setSyncStatus({ state: 'offline' });
  };
  const onVisible = () => {
    if (document.visibilityState === 'visible') wake();
  };

  /** Without a network, renewing an expired session is tried for half a minute. */
  async function showOfflineAtStart() {
    const email = await getMeta<string | null>('email');
    if (email && useSyncStatus.getState().state === 'starting') await showOffline();
  }

  connect = connectTo;
  retryNow = () => {
    failures = 0;
    active?.engine.forgetFailures();
    wake();
  };
  // First, before the client removes the result from the address.
  void getRedirectResult().then((notice) => {
    if (notice && connect === connectTo) setSyncStatus({ notice });
  });
  if (!navigator.onLine) void showOfflineAtStart().catch(() => undefined);
  const stopAuth = onAuthChange((account, event) => {
    if (account || event === 'SIGNED_OUT') void connectTo(account);
    else void reconnect();
  });
  const interval = setInterval(onVisible, INTERVAL_MS);
  window.addEventListener('online', wake);
  window.addEventListener('offline', onOffline);
  document.addEventListener('visibilitychange', onVisible);

  return () => {
    connect = null;
    retryNow = null;
    disconnect();
    stopAuth();
    clearInterval(interval);
    window.removeEventListener('online', wake);
    window.removeEventListener('offline', onOffline);
    document.removeEventListener('visibilitychange', onVisible);
  };
}

/** Tries at once, however long the wait after the last failure would be. */
export function syncNow(): void {
  retryNow?.();
}

/** For the `other-account` state: replaces this device's data with the signed-in account's. */
export async function eraseAndSwitch(): Promise<void> {
  const account = await getAccount();
  if (!account) throw new Error('Not signed in');
  // The lock waits for a run in another tab, which could otherwise refill the device.
  await withSyncLock(clearLocalData);
  await connect?.(null);
  await connect?.(account);
}

/** Why `fetchBlobNow` failed, as the message of its error. */
export type FetchProblem = 'offline' | 'signed-out' | 'not-found';

const problem = (reason: FetchProblem, cause?: unknown) => new Error(reason, { cause });

/** At launch, or on coming back online, connecting takes a moment. */
function whenConnected(): Promise<Remote> {
  return new Promise((resolve, reject) => {
    const settle = (reason?: FetchProblem) => {
      clearTimeout(timer);
      unsubscribe();
      if (reason) reject(problem(reason));
      else resolve(active!.remote);
    };
    const check = () => {
      const { state, error } = useSyncStatus.getState();
      if (!navigator.onLine) settle('offline');
      else if (active) settle();
      else if (state === 'off' || state === 'signed-out') settle('signed-out');
      else if (state === 'error' && error === OTHER_ACCOUNT) settle('signed-out');
    };
    const timer = setTimeout(() => settle('offline'), CONNECT_MS);
    const unsubscribe = useSyncStatus.subscribe(check);
    check();
  });
}

/** A file's bytes, downloaded now if they are only in the cloud. Fails with a `FetchProblem`. */
export async function fetchBlobNow(id: string): Promise<Blob> {
  const local = await getBlob(id);
  if (local) return local;
  const remote = await whenConnected();
  const path = await getMissingBlobPath(id);
  if (!path) throw problem('not-found');

  let blob: Blob | null;
  try {
    blob = await remote.download(path);
  } catch (error) {
    const isSignedOut = error instanceof Error && error.message === SESSION_LOST;
    throw problem(isSignedOut ? 'signed-out' : 'offline', error);
  }
  if (!blob) throw problem('not-found');

  let stored: Blob | undefined;
  try {
    stored = await storeDownloadedBlob(id, blob, path);
  } catch {
    // No room to keep it, but it can still be shown.
    return blob;
  }
  stored ??= await getBlob(id);
  if (!stored) throw problem('not-found');
  return stored;
}
