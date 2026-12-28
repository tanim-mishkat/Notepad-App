import { create } from 'zustand';
import { isSyncConfigured } from './config';

// Values of `error` the UI can explain. Anything else is a message from the browser or server.
/** The signed-in account is not the one this device's data belongs to. */
export const OTHER_ACCOUNT = 'other-account';
/** The session has expired or was replaced. */
export const SESSION_LOST = 'session-lost';
/** No room on this device for files that are in the cloud. */
export const DEVICE_FULL = 'device-full';
/** Everything is synced except items the server refused; they are tried again later. */
export const ITEM_FAILED = 'item-failed';
/** Comes with the state `synced`: only files that failed to transfer are left, to be retried. */
export const FILES_WAITING = 'files-waiting';

export interface SyncStatus {
  /** `starting` until the stored session has been read. */
  state: 'off' | 'starting' | 'signed-out' | 'offline' | 'syncing' | 'synced' | 'error';
  /** Items with changes the cloud does not have yet. Counted only while signed in. */
  pending: number;
  lastSyncedAt: number | null;
  /** While offline, the last one known. */
  email: string | null;
  error: string | null;
  /** How a sign-in on another page (Google) ended. Read it with `takeNotice`. */
  notice: 'signed-in' | { error: string } | null;
}

export const useSyncStatus = create<SyncStatus>()(() => ({
  state: isSyncConfigured ? 'starting' : 'off',
  pending: 0,
  lastSyncedAt: null,
  email: null,
  error: null,
  notice: null,
}));

export const setSyncStatus = (patch: Partial<SyncStatus>) => useSyncStatus.setState(patch);

/** Returns the notice once. */
export function takeNotice(): SyncStatus['notice'] {
  const { notice } = useSyncStatus.getState();
  if (notice) setSyncStatus({ notice: null });
  return notice;
}
