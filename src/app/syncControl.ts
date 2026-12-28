import { create } from 'zustand';
import { isSyncConfigured } from '../sync/config';
import { takeNotice, useSyncStatus } from '../sync/status';
import { toast } from '../ui/toast';

/** supabase-js is heavy, so everything except config and status is loaded on demand. */
export const loadSync = () => import('../sync');

let started = false;

/** Set when the sync code itself did not load, so nothing is known about the session. */
export const useSyncLoad = create(() => ({ failed: false }));

/** Syncs at once, starting sync if that has not worked yet. */
export async function syncNow() {
  const sync = await loadSync().catch((error: unknown) => {
    useSyncLoad.setState({ failed: true });
    throw error;
  });
  useSyncLoad.setState({ failed: false });
  if (started) return sync.syncNow();
  started = true;
  useSyncStatus.subscribe(showNotice);
  sync.startSync();
}

/** Google signs in on its own page, so the result comes with the next launch. */
function showNotice() {
  const notice = takeNotice();
  if (!notice) return;
  toast(notice === 'signed-in' ? 'Signed in.' : 'Could not sign in with Google, so try again.');
}

/** Runs on every launch, so that a return from Google sign-in is picked up. */
export function startSyncAfterPaint() {
  if (!isSyncConfigured) return;
  setTimeout(() => {
    // Shown with a "Try again" in Settings.
    void syncNow().catch(() => {
      if (!useSyncLoad.getState().failed) useSyncStatus.setState({ state: 'error' });
    });
  }, 200);
}

export const useSignedIn = () =>
  useSyncStatus(({ state }) => !['off', 'starting', 'signed-out'].includes(state));

/** A file that is only in the cloud, downloaded now. On failure see `fetchProblem`. */
export const fetchBlob = async (id: string): Promise<Blob> => (await loadSync()).fetchBlobNow(id);

/** For bytes that are not here and, over `MAX_UPLOAD_BYTES`, were never uploaded. */
export const TOO_LARGE_ELSEWHERE =
  'This file is on the device that added it. It is too large to back up.';

const FETCH_PROBLEMS: Record<string, string> = {
  'not-found': 'This file is no longer in the cloud.',
  'signed-out': 'Not on this device yet. Sign in to download.',
};

/** One line for why `fetchBlob` failed. */
export const fetchProblem = (error: unknown) =>
  (error instanceof Error && FETCH_PROBLEMS[error.message]) ||
  'Not on this device yet. Connect to download.';
