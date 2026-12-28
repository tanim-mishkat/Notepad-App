import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createItem, db, updateItem } from '../db';
import type { Account } from './auth';
import { installFakeLocks } from './fakeLocks';
import { createFakeRemote } from './fakeRemote';
import type { Remote } from './remote';

const fake = vi.hoisted(() => ({
  remote: undefined as unknown,
  getAccount: async (): Promise<unknown> => null,
  redirect: null as unknown,
  emit: undefined as unknown,
}));

vi.mock('./config', () => ({ isSyncConfigured: true }));
vi.mock('./client', () => ({ openConnection: () => ({}) }));
vi.mock('./remote', async (original) => ({
  ...(await original<typeof import('./remote')>()),
  createRemote: () => fake.remote,
}));
vi.mock('./auth', () => ({
  getAccount: () => fake.getAccount(),
  getRedirectResult: async () => fake.redirect,
  onAuthChange: (callback: unknown) => {
    fake.emit = callback;
    return () => undefined;
  },
}));

const { eraseAndSwitch, fetchBlobNow, startSync, syncNow } = await import('./index');
const { takeNotice, useSyncStatus } = await import('./status');

const status = () => useSyncStatus.getState();
const emit = (account: Account | null, event: string) =>
  (fake.emit as (account: Account | null, event: string) => void)(account, event);
function signIn(id: string) {
  server.session.userId = id;
  const account = { id, email: `${id}@x.y` };
  fake.getAccount = async () => account;
  emit(account, 'SIGNED_IN');
}
function signOut() {
  server.session.userId = undefined;
  fake.getAccount = async () => null;
  emit(null, 'SIGNED_OUT');
}
const until = (state: string) =>
  vi.waitFor(() => expect(status().state).toBe(state), { timeout: 4000 });
const setOnline = (onLine: boolean) => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(onLine);
  window.dispatchEvent(new Event(onLine ? 'online' : 'offline'));
};
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let server: ReturnType<typeof createFakeRemote>;
let stop: () => void;

beforeEach(async () => {
  await db.delete();
  await db.open();
  server = createFakeRemote();
  fake.remote = server.remote;
  fake.getAccount = async () => null;
  fake.redirect = null;
  useSyncStatus.setState({ state: 'starting', email: null, notice: null });
  stop = startSync();
});

afterEach(() => {
  stop();
  vi.restoreAllMocks();
});

it('syncs on sign-in, after an edit, and not after signing out', async () => {
  const note = await createItem({ kind: 'note', content: 'one' });
  signIn('a');
  await until('synced');
  expect(status()).toMatchObject({ email: 'a@x.y', error: null });
  expect(server.rows.size).toBe(1);

  await updateItem(note.id, { content: 'two' });
  await vi.waitFor(() => expect(status().pending).toBe(1));
  await vi.waitFor(() => expect(server.rows.get(note.id)!.content).toBe('two'), { timeout: 4000 });
  await vi.waitFor(() => expect(status().pending).toBe(0));

  signOut();
  await until('signed-out');
  const list = vi.spyOn(server.remote, 'listChanges');
  setOnline(true);
  await updateItem(note.id, { content: 'three' });
  await pause(50);
  expect(list).not.toHaveBeenCalled();
  expect(status().pending).toBe(0);
  expect(await db.items.count()).toBe(1);
}, 10_000);

it('stops the run of an account that signs out', async () => {
  const close = vi.spyOn(server.remote, 'close');
  signIn('a');
  await until('synced');
  signOut();
  expect(close).toHaveBeenCalled();
});

it('reports a failure and recovers when back online', async () => {
  vi.spyOn(server.remote, 'listChanges').mockRejectedValueOnce(new Error('down'));
  signIn('a');
  await until('error');
  expect(status().error).toBe('down');
  setOnline(true);
  await until('synced');
  expect(status().error).toBeNull();
});

it('tries again by itself after a failure, waiting longer each time', async () => {
  const list = vi.spyOn(server.remote, 'listChanges').mockRejectedValue(new Error('down'));
  const timeouts = vi.spyOn(globalThis, 'setTimeout');
  /** Runs the retry timer that was set for `ms`. */
  const elapse = async (ms: number) => {
    const isRetry = () => timeouts.mock.calls.findLastIndex((call) => call[1] === ms);
    await vi.waitFor(() => expect(isRetry()).toBeGreaterThanOrEqual(0));
    (timeouts.mock.calls[isRetry()][0] as () => void)();
  };
  signIn('a');
  await elapse(5_000);
  await elapse(10_000);
  await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(3));
  await until('error');
  list.mockRestore();
  await elapse(20_000);
  await until('synced');
});

it('goes on at normal pace when only one item is refused', async () => {
  const bad = await createItem({ kind: 'note', name: 'bad' });
  const good = await createItem({ kind: 'note', name: 'good' });
  const { push } = server.remote;
  vi.spyOn(server.remote, 'push').mockImplementation(async (items, user) => [
    ...(await push(
      items.filter((item) => item.id !== bad.id),
      user,
    )),
    { id: bad.id, rev: null, applied: false, error: 'refused' },
  ]);
  signIn('a');
  await until('error');
  expect(status().error).toBe('item-failed');
  expect(status().lastSyncedAt).not.toBeNull();
  await vi.waitFor(() => expect(status().pending).toBe(1));

  await updateItem(good.id, { content: 'two' });
  await vi.waitFor(() => expect(server.rows.get(good.id)!.content).toBe('two'), { timeout: 4000 });
}, 10_000);

describe('files that fail on the network', () => {
  const failed = () => Promise.reject(new TypeError('Failed to fetch'));

  it.each(['upload', 'download'] as const)('do not slow down edits (%s)', async (direction) => {
    const note = await createItem({ kind: 'note', content: 'one' });
    if (direction === 'upload') {
      await createItem({ kind: 'pdf', name: 'f.pdf', blob: new Blob(['x']) });
    } else {
      server.add({ id: 'f', kind: 'pdf', blobPath: 'p', size: 5 });
    }
    const transfer = vi.spyOn(server.remote, direction).mockImplementation(failed);
    signIn('a');
    await until('synced');
    expect(status().error).toBe('files-waiting');

    // Many failures later, an edit still takes no longer than usual.
    for (let i = 0; i < 6; i++) {
      syncNow();
      await vi.waitFor(() => expect(transfer).toHaveBeenCalledTimes(i + 2));
      await until('synced');
    }
    await updateItem(note.id, { content: 'two' });
    await vi.waitFor(() => expect(server.rows.get(note.id)!.content).toBe('two'), {
      timeout: 4000,
    });
    await until('synced');
    expect(status().error).toBe('files-waiting');
    await vi.waitFor(() => expect(status().pending).toBe(direction === 'upload' ? 1 : 0));

    transfer.mockRestore();
    server.files.set('p', new Blob(['x']));
    syncNow();
    await vi.waitFor(() => expect(status()).toMatchObject({ state: 'synced', error: null }));
  });

  it('do not hide that the device went offline', async () => {
    await createItem({ kind: 'pdf', name: 'f.pdf', blob: new Blob(['x']) });
    const upload = vi.spyOn(server.remote, 'upload').mockImplementation(async () => {
      setOnline(false);
      return failed();
    });
    signIn('a');
    await vi.waitFor(() => expect(upload).toHaveBeenCalled());
    await pause(50);
    expect(status().state).toBe('offline');
  });

  it('are tried again by themselves', async () => {
    const note = await createItem({ kind: 'pdf', name: 'f.pdf', blob: new Blob(['x']) });
    vi.spyOn(server.remote, 'upload').mockImplementationOnce(failed);
    const timeouts = vi.spyOn(globalThis, 'setTimeout');
    signIn('a');
    await until('synced');
    const retry = timeouts.mock.calls.findLast(([, ms]) => ms! > 5_000 && ms! <= 10_000);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_000);
    (retry![0] as () => void)();
    await vi.waitFor(() => expect(server.rows.has(note.id)).toBe(true));
  });
});

it('does not run again because items were synced', async () => {
  const note = await createItem({ kind: 'note', content: 'one' });
  signIn('a');
  // One more run follows, for what was there when it began to watch.
  await pause(2_300);
  await until('synced');
  await updateItem(note.id, { content: 'two' });
  await vi.waitFor(() => expect(server.rows.get(note.id)!.content).toBe('two'), { timeout: 4000 });
  await until('synced');
  const list = vi.spyOn(server.remote, 'listChanges');
  await pause(2_300);
  expect(list).not.toHaveBeenCalled();
}, 12_000);

it('runs again when a row kept changing, instead of claiming to be done', async () => {
  const note = await createItem({ kind: 'note', name: 'n' });
  signIn('a');
  await until('synced');
  const { push } = server.remote;
  let collisions = 0;
  vi.spyOn(server.remote, 'push').mockImplementation(async (items, user) => {
    if (collisions++ < 3) server.edit(note.id, { pinned: true, editedAt: 1 });
    return push(items, user);
  });
  await updateItem(note.id, { name: 'mine' });
  await vi.waitFor(() => expect(collisions).toBe(3), { timeout: 4000 });
  await pause(100);
  expect(status()).toMatchObject({ state: 'syncing', pending: 1 });
  await until('synced');
  expect(server.rows.get(note.id)!.name).toBe('mine');
}, 10_000);

it('shows an expired session as offline, not as signed out, and resumes online', async () => {
  fake.getAccount = async () => Promise.reject(new Error('Failed to fetch'));
  setOnline(false);
  emit(null, 'INITIAL_SESSION');
  await until('offline');

  server.session.userId = 'a';
  fake.getAccount = async () => ({ id: 'a', email: 'a@x.y' });
  setOnline(true);
  await until('synced');
});

it('shows signed out when there is no session', async () => {
  useSyncStatus.setState({ state: 'offline' });
  emit(null, 'INITIAL_SESSION');
  await until('signed-out');
});

it('connects at the next occasion after the database failed', async () => {
  vi.spyOn(db.meta, 'put').mockRejectedValueOnce(new Error('broken'));
  signIn('a');
  await until('error');
  setOnline(true);
  await until('synced');
});

describe('another account', () => {
  let locks: ReturnType<typeof installFakeLocks>;

  beforeEach(() => {
    locks = installFakeLocks();
  });
  afterEach(() => locks.uninstall());

  it('is refused until told to erase this device', async () => {
    signIn('a');
    await until('synced');
    await createItem({ kind: 'note', name: 'of a' });
    signOut();
    await until('signed-out');

    server.add({ id: 'n', name: 'of b' });
    signIn('b');
    await until('error');
    expect(status()).toMatchObject({ error: 'other-account', email: 'b@x.y' });
    expect(server.rows.size).toBe(1);

    await eraseAndSwitch();
    await until('synced');
    expect((await db.items.toArray()).map((item) => item.name)).toEqual(['of b']);
  });

  it('waits with erasing for a run in another tab', async () => {
    let endRun = () => {};
    const run = new Promise<void>((resolve) => (endRun = resolve));
    void navigator.locks.request('notepad-sync', () => run);
    await createItem({ kind: 'note' });
    fake.getAccount = async () => ({ id: 'b', email: null });
    const erased = eraseAndSwitch();
    await pause(50);
    expect(await db.items.count()).toBe(1);
    endRun();
    await erased;
    expect(await db.items.count()).toBe(0);
  });

  it('does not erase without an account to switch to', async () => {
    await createItem({ kind: 'note' });
    await expect(eraseAndSwitch()).rejects.toThrow('Not signed in');
    expect(await db.items.count()).toBe(1);
  });
});

it('syncs at once on request, and starts the backoff over', async () => {
  const list = vi.spyOn(server.remote, 'listChanges').mockRejectedValue(new Error('down'));
  signIn('a');
  await until('error');
  const timeouts = vi.spyOn(globalThis, 'setTimeout');
  syncNow();
  await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(timeouts.mock.calls.map((call) => call[1])).toContain(5_000));
  list.mockRestore();
  syncNow();
  await until('synced');
});

describe('starting', () => {
  it('lasts until the session has been read', async () => {
    expect(status().state).toBe('starting');
    await pause(50);
    expect(status().state).toBe('starting');
    emit(null, 'INITIAL_SESSION');
    await until('signed-out');
  });

  it('shows who is signed in while offline with an expired session', async () => {
    signIn('a');
    await until('synced');
    stop();

    // The next launch: the client keeps trying to renew the session for a while.
    useSyncStatus.setState({ state: 'starting', email: null });
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    stop = startSync();
    await until('offline');
    expect(status().email).toBe('a@x.y');

    useSyncStatus.setState({ state: 'starting', email: null });
    fake.getAccount = async () => Promise.reject(new Error('Failed to fetch'));
    emit(null, 'INITIAL_SESSION');
    await until('offline');
    expect(status().email).toBe('a@x.y');
  });

  it('forgets the email on signing out', async () => {
    signIn('a');
    await until('synced');
    signOut();
    await until('signed-out');
    await vi.waitFor(async () => expect((await db.meta.get('email'))!.value).toBeNull());
    stop();

    useSyncStatus.setState({ state: 'starting' });
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    stop = startSync();
    await pause(50);
    expect(status().state).toBe('starting');
  });
});

it.each(['signed-in', { error: 'access_denied' }])('gives the result %j once', async (result) => {
  stop();
  fake.redirect = result;
  stop = startSync();
  await vi.waitFor(() => expect(status().notice).toEqual(result));
  expect(takeNotice()).toEqual(result);
  expect(takeNotice()).toBeNull();
});

describe('downloading a single file', () => {
  const missingFile = async () => {
    signIn('a');
    await until('synced');
    vi.spyOn(server.remote as Remote, 'download').mockResolvedValue(null);
    server.add({ id: 'f', kind: 'pdf', blobPath: 'p', size: 1 });
    syncNow();
    await vi.waitFor(async () => expect((await db.items.get('f'))?.needsBlob).toBe(1));
    await until('synced');
    return vi.mocked(server.remote.download);
  };

  it('stores it', async () => {
    const download = await missingFile();
    download.mockResolvedValue(new Blob(['x']));
    expect(await fetchBlobNow('f')).toBeDefined();
    expect(download).toHaveBeenLastCalledWith('p');
    expect((await db.items.get('f'))!.needsBlob).toBe(0);
    download.mockClear();
    expect(await fetchBlobNow('f')).toBeDefined();
    expect(download).not.toHaveBeenCalled();
  });

  it('waits for sync to connect', async () => {
    const download = await missingFile();
    stop();
    useSyncStatus.setState({ state: 'starting' });
    const file = fetchBlobNow('f');
    await pause(50);
    download.mockResolvedValue(new Blob(['x']));
    stop = startSync();
    signIn('a');
    expect(await file).toBeDefined();
  });

  it('does not wait for ever', async () => {
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((task: () => void, ms?: number) => {
      if (ms === 10_000) queueMicrotask(task);
      return 0;
    }) as typeof setTimeout);
    await expect(fetchBlobNow('f')).rejects.toThrow('offline');
  });

  it('says why it failed', async () => {
    const download = await missingFile();
    await expect(fetchBlobNow('f')).rejects.toThrow('not-found');
    await expect(fetchBlobNow('unknown')).rejects.toThrow('not-found');
    download.mockRejectedValue(new Error('Failed to fetch'));
    await expect(fetchBlobNow('f')).rejects.toThrow('offline');
    download.mockRejectedValue(new Error('session-lost'));
    await expect(fetchBlobNow('f')).rejects.toThrow('signed-out');

    setOnline(false);
    download.mockClear();
    await expect(fetchBlobNow('f')).rejects.toThrow('offline');
    setOnline(true);
    signOut();
    await until('signed-out');
    await expect(fetchBlobNow('f')).rejects.toThrow('signed-out');
    expect(download).not.toHaveBeenCalled();
  });
});
