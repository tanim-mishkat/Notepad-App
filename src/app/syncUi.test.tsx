import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createItem, db, draftKey, getItem, MAX_UPLOAD_BYTES, writeDraft } from '../db';
import { FILES_WAITING, OTHER_ACCOUNT, useSyncStatus } from '../sync/status';
import { duplicate, exportItem } from '../files/actions';
import FileRow from '../files/FileRow';
import Toaster from '../ui/Toaster';
import Home from './Home';
import Settings from './Settings';
import SyncButton from './SyncButton';
import { startSyncAfterPaint } from './syncControl';
import WithBlob from './WithBlob';

const env = vi.hoisted(() => ({ configured: true, native: false }));
const sync = vi.hoisted(() => ({
  startSync: vi.fn(() => () => {}),
  syncNow: vi.fn(),
  signInWithEmail: vi.fn(),
  verifyEmailCode: vi.fn(),
  signInWithGoogle: vi.fn(),
  signOut: vi.fn(),
  eraseAndSwitch: vi.fn(),
  fetchBlobNow: vi.fn(),
}));
vi.mock('../sync', () => sync);
vi.mock('../sync/config', () => ({
  get isSyncConfigured() {
    return env.configured;
  },
}));
vi.mock('../platform/env', () => ({
  get isNative() {
    return env.native;
  },
}));

// jsdom has no modal dialogs.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.open = true;
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.open = false;
};

beforeEach(async () => {
  Object.assign(env, { configured: true, native: false });
  useSyncStatus.setState({
    state: 'signed-out',
    pending: 0,
    lastSyncedAt: null,
    email: null,
    error: null,
    notice: null,
  });
  vi.clearAllMocks();
  localStorage.clear();
  await db.delete();
  await db.open();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const signInSheet = () =>
  document.querySelector<HTMLDialogElement>('dialog[aria-label="Sign in"]')!;
const signedIn = { state: 'synced', email: 'me@example.com' } as const;

async function sendCode() {
  render(
    <>
      <Settings />
      <Toaster />
    </>,
  );
  fireEvent.click(button('Sign in'));
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'me@example.com' } });
  fireEvent.click(button('Send code'));
  return screen.findByLabelText('Code');
}

async function confirmErase() {
  const erase = button('Erase');
  await waitFor(() => expect(erase.disabled).toBe(false));
  fireEvent.click(erase);
}

it('shows no sync UI when sync is not configured', () => {
  env.configured = false;
  useSyncStatus.setState({ state: 'off' });
  render(
    <>
      <Home />
      <Settings />
    </>,
  );
  expect(screen.queryByRole('button', { name: /sync/i })).toBeNull();
  expect(screen.queryByRole('heading', { name: 'Sync' })).toBeNull();
});

it.each([
  ['signed-out', 'Sync is off'],
  ['syncing', 'Syncing'],
  ['synced', 'Synced'],
  ['offline', 'Offline, not synced'],
  ['error', 'Sync problem'],
] as const)('names the Home button when %s', (state, label) => {
  useSyncStatus.setState({ state });
  render(<SyncButton />);
  expect(button(label)).toBeDefined();
});

it('signs in with an emailed code, pasted with a space, and closes', async () => {
  const code = await sendCode();
  fireEvent.change(code, { target: { value: '123 456' } });
  expect(await screen.findByText('Signed in.')).toBeDefined();
  expect(sync.verifyEmailCode).toHaveBeenCalledExactlyOnceWith('me@example.com', '123456');
  expect(signInSheet().open).toBe(false);
});

it('keeps the sheet open and explains a wrong code', async () => {
  sync.verifyEmailCode.mockRejectedValueOnce({ status: 403, code: 'otp_expired' });
  fireEvent.change(await sendCode(), { target: { value: '000000' } });
  expect(await screen.findByText('That code is wrong or expired.')).toBeDefined();
  expect(signInSheet().open).toBe(true);
});

it('counts down 60 seconds before allowing a resend', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await sendCode();
  expect(button('Resend in 60 s').disabled).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(18_000));
  expect(button('Resend in 42 s').disabled).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(42_000));
  expect(button('Resend code').disabled).toBe(false);
});

it('locks the email while sending and keeps the address the code went to', async () => {
  let sent = () => {};
  sync.signInWithEmail.mockReturnValueOnce(new Promise<void>((resolve) => (sent = resolve)));
  render(<Settings />);
  fireEvent.click(button('Sign in'));
  const email = screen.getByLabelText<HTMLInputElement>('Email');
  fireEvent.change(email, { target: { value: 'me@example.com' } });
  fireEvent.click(button('Send code'));
  expect(email.readOnly).toBe(true);

  // Forced past `readOnly`, to check that the address was captured.
  fireEvent.change(email, { target: { value: 'other@example.com' } });
  await act(async () => sent());
  expect(await screen.findByText('Sent to me@example.com.')).toBeDefined();
  fireEvent.change(screen.getByLabelText('Code'), { target: { value: '123456' } });
  await waitFor(() =>
    expect(sync.verifyEmailCode).toHaveBeenCalledExactlyOnceWith('me@example.com', '123456'),
  );
});

it('offers Google on the web only', () => {
  const { unmount } = render(<Settings />);
  fireEvent.click(button('Sign in'));
  expect(button('Continue with Google')).toBeDefined();
  unmount();

  env.native = true;
  render(<Settings />);
  fireEvent.click(button('Sign in'));
  expect(screen.queryByRole('button', { name: 'Continue with Google' })).toBeNull();
});

it('offers to erase and switch when the device holds another account', async () => {
  useSyncStatus.setState({ ...signedIn, state: 'error', error: OTHER_ACCOUNT });
  render(<Settings />);
  expect(screen.getByText("This device holds another account's files.")).toBeDefined();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  fireEvent.click(button('Erase and switch'));
  await confirmErase();
  await waitFor(() => expect(sync.eraseAndSwitch).toHaveBeenCalled());
});

it('says when only some files are still waiting to transfer', () => {
  useSyncStatus.setState({ ...signedIn, state: 'synced', error: FILES_WAITING });
  render(<Settings />);
  expect(screen.getByText('Some files are waiting for a better connection.')).toBeDefined();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
});

it('counts what would be lost before erasing on sign out', async () => {
  for (const name of ['one', 'two']) {
    await createItem({ kind: 'note', name, parentId: null, content: name });
  }
  useSyncStatus.setState(signedIn);
  render(<Settings />);
  fireEvent.click(button('Sign out'));
  fireEvent.click(button('Sign out and erase this device'));
  expect(
    await screen.findByText('2 items are only on this device and will be deleted.'),
  ).toBeDefined();
  await confirmErase();
  await waitFor(() => expect(sync.signOut).toHaveBeenCalledWith({ erase: true }));
});

it('counts unsaved drafts in the erase warning', async () => {
  await createItem({ kind: 'note', name: 'one', parentId: null, content: 'one' });
  writeDraft(draftKey('other', 'editor'), 'unsaved', [], crypto.randomUUID());
  useSyncStatus.setState(signedIn);
  render(<Settings />);
  fireEvent.click(button('Sign out'));
  fireEvent.click(button('Sign out and erase this device'));
  expect(
    await screen.findByText('2 items are only on this device and will be deleted.'),
  ).toBeDefined();
});

it('claims nothing about sync until the session has been read', () => {
  useSyncStatus.setState({ state: 'starting' });
  render(
    <>
      <SyncButton />
      <Settings />
    </>,
  );
  expect(screen.getByText('Checking sign-in…')).toBeDefined();
  expect(screen.queryByRole('button', { name: /sync|sign/i })).toBeNull();
});

it('starts sync at launch, announces a return from Google, and retries at once', async () => {
  startSyncAfterPaint();
  await waitFor(() => expect(sync.startSync).toHaveBeenCalledOnce());
  render(
    <>
      <Settings />
      <Toaster />
    </>,
  );
  act(() => useSyncStatus.setState({ notice: 'signed-in' }));
  expect(await screen.findByText('Signed in.')).toBeDefined();
  expect(useSyncStatus.getState().notice).toBeNull();
  act(() => useSyncStatus.setState({ notice: { error: 'access_denied' } }));
  expect(await screen.findByText('Could not sign in with Google, so try again.')).toBeDefined();

  act(() => useSyncStatus.setState({ ...signedIn, state: 'error', error: 'down' }));
  fireEvent.click(button('Try again'));
  await waitFor(() => expect(sync.syncNow).toHaveBeenCalledOnce());
  expect(sync.startSync).toHaveBeenCalledOnce();
});

it.each([
  ['offline', 'Not on this device yet. Connect to download.'],
  ['signed-out', 'Not on this device yet. Sign in to download.'],
  ['not-found', 'This file is no longer in the cloud.'],
])('explains why a file cannot be shown: %s', async (reason, message) => {
  const item = await createItem({ kind: 'pdf', name: 'f.pdf', blob: new Blob(['x']) });
  await db.blobs.clear();
  sync.fetchBlobNow.mockRejectedValueOnce(new Error(reason));
  render(<WithBlob item={item}>{() => 'shown'}</WithBlob>);
  expect(await screen.findByText(message)).toBeDefined();

  sync.fetchBlobNow.mockResolvedValueOnce(new Blob(['x']));
  fireEvent.click(button('Try again'));
  expect(await screen.findByText('shown')).toBeDefined();
});

it.each(['share', 'save'] as const)('explains why it cannot %s a file', async (mode) => {
  const { id } = await createItem({ kind: 'pdf', name: 'f.pdf', blob: new Blob(['x']) });
  await db.blobs.clear();
  render(<Toaster />);
  sync.fetchBlobNow.mockRejectedValueOnce(new Error('not-found'));
  await act(() => exportItem(id, mode));
  expect(screen.getByText('This file is no longer in the cloud.')).toBeDefined();
  sync.fetchBlobNow.mockRejectedValueOnce(new Error('offline'));
  await act(() => exportItem(id, mode));
  expect(screen.getByText('Not on this device yet. Connect to download.')).toBeDefined();
});

it('marks a file too large to back up', async () => {
  const item = await createItem({ kind: 'pdf', name: 'f.pdf', blob: new Blob(['x']) });
  useSyncStatus.setState(signedIn);
  render(<FileRow item={{ ...item, size: MAX_UPLOAD_BYTES + 1 }} />);
  expect(screen.getByRole('img', { name: 'Not backed up: too large' })).toBeDefined();
});

it('does not try to download a file that was too large to back up', async () => {
  const message = 'This file is on the device that added it. It is too large to back up.';
  const { id } = await createItem({ kind: 'pdf', name: 'f.pdf', blob: new Blob(['x']) });
  await db.items.update(id, { size: MAX_UPLOAD_BYTES + 1 });
  await db.blobs.clear();
  const viewer = render(<WithBlob item={(await getItem(id))!}>{() => 'shown'}</WithBlob>);
  expect(await screen.findByText(message)).toBeDefined();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  viewer.unmount();

  render(<Toaster />);
  for (const mode of ['share', 'save'] as const) {
    await act(() => exportItem(id, mode));
    expect(screen.getByText(message)).toBeDefined();
  }
  expect(sync.fetchBlobNow).not.toHaveBeenCalled();
});

it('says how to duplicate a file that is not downloaded', async () => {
  const { id } = await createItem({ kind: 'pdf', name: 'f.pdf', blob: new Blob(['x']) });
  await db.blobs.clear();
  render(<Toaster />);
  await act(() => duplicate(id));
  expect(screen.getByText('Open this file once to download it, then try again.')).toBeDefined();
});
