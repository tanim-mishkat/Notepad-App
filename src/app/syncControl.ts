import { isSyncConfigured } from '../sync/config';
import { takeNotice, useSyncStatus } from '../sync/status';
import { toast } from '../ui/toast';

/** supabase-js is heavy, so everything except config and status is loaded on demand. */
export const loadSync = () => import('../sync');

let started = false;

/** Syncs at once, starting sync if that has not worked yet. */
export async function syncNow() {
  const sync = await loadSync();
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
    void syncNow().catch(() => useSyncStatus.setState({ state: 'error' }));
  }, 200);
}

export const useSignedIn = () =>
  useSyncStatus(({ state }) => !['off', 'starting', 'signed-out'].includes(state));

/** A file that is only in the cloud, downloaded now. On failure see `fetchProblem`. */
export const fetchBlob = async (id: string): Promise<Blob> => (await loadSync()).fetchBlobNow(id);

/** One line for why `fetchBlob` failed. */
export const fetchProblem = (error: unknown) =>
  error instanceof Error && error.message === 'not-found'
    ? 'This file is no longer in the cloud.'
    : 'Not on this device yet. Connect to download.';
