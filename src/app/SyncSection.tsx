import { ArrowLeftRight, ChevronRight, LogOut } from 'lucide-react';
import { useState } from 'react';
import { toastError } from '../files/errors';
import {
  DEVICE_FULL,
  FILES_WAITING,
  ITEM_FAILED,
  OTHER_ACCOUNT,
  SESSION_LOST,
  useSyncStatus,
  type SyncStatus,
} from '../sync/status';
import Button from '../ui/Button';
import ErrorText from '../ui/ErrorText';
import { useSingleFlight } from '../ui/useSingleFlight';
import { formatRelativeTime } from './format';
import SettingsRow from './SettingsRow';
import SignInSheet from './SignInSheet';
import SignOutSheet, { type SignOutStart } from './SignOutSheet';
import { loadSync, syncNow, useSignedIn, useSyncLoad } from './syncControl';

const PROBLEMS: Record<string, string> = {
  [OTHER_ACCOUNT]: "This device holds another account's files.",
  [SESSION_LOST]: 'Your sign-in expired, so sign out and sign in again.',
  [DEVICE_FULL]: 'This device is full, so some files were not downloaded.',
  [ITEM_FAILED]: 'Some items could not be synced.',
};

function statusLine({ state, pending, lastSyncedAt, error }: SyncStatus): string {
  if (state === 'syncing') return 'Syncing…';
  const waiting = pending ? `${pending} waiting` : '';
  if (state === 'offline') return waiting ? `Offline · ${waiting}` : 'Offline';
  // Everything else is synced; these retry on their own.
  if (error === FILES_WAITING) return 'Some files are waiting for a better connection.';
  if (waiting) return waiting;
  return lastSyncedAt ? `Synced · ${formatRelativeTime(lastSyncedAt)}` : 'Synced';
}

export default function SyncSection() {
  const status = useSyncStatus();
  const signedIn = useSignedIn();
  const loadFailed = useSyncLoad((load) => load.failed);
  const once = useSingleFlight();
  // `id` gives each opening a fresh form.
  const [signIn, setSignIn] = useState({ open: false, id: 0 });
  const [signOut, setSignOut] = useState<{ open: boolean; id: number; start: SignOutStart }>({
    open: false,
    id: 0,
    start: 'choose',
  });

  const openSignOut = (start: SignOutStart) =>
    setSignOut(({ id }) => ({ open: true, id: id + 1, start }));
  const otherAccount = status.state === 'error' && status.error === OTHER_ACCOUNT;

  const retry = () =>
    once(() => syncNow().catch((error) => toastError(error, 'Could not sync, so try again.')));
  // Keeps the files, so it needs no confirmation.
  const leave = () =>
    once(async () => {
      try {
        await (await loadSync()).signOut({ erase: false });
      } catch (error) {
        toastError(error, 'Could not sign out, so try again.');
      }
    });

  return (
    <section aria-labelledby="sync" className="mb-6">
      <h2 id="sync" className="px-4 py-2 text-sm font-medium text-text-2">
        Sync
      </h2>
      <ul className="border-t border-line">
        {loadFailed ? (
          <li className="flex min-h-16 items-center justify-between gap-4 border-b border-line px-4 py-3">
            Sync could not start.
            <Button variant="secondary" onClick={retry}>
              Try again
            </Button>
          </li>
        ) : status.state === 'starting' ? (
          <li className="flex min-h-14 items-center border-b border-line px-4 text-text-3">
            Checking sign-in…
          </li>
        ) : !signedIn ? (
          <SettingsRow
            label="Sign in"
            icon={ChevronRight}
            onClick={() => setSignIn(({ id }) => ({ open: true, id: id + 1 }))}
          />
        ) : (
          <>
            <li className="flex min-h-16 flex-col justify-center border-b border-line px-4 py-3">
              {status.email && <p className="truncate">{status.email}</p>}
              {status.state === 'error' ? (
                <>
                  <ErrorText className="mt-1">
                    {PROBLEMS[status.error ?? ''] ?? 'Sync did not finish.'}
                  </ErrorText>
                  {!otherAccount && (
                    <Button variant="secondary" className="mt-3 self-start" onClick={retry}>
                      Try again
                    </Button>
                  )}
                </>
              ) : (
                <p className="text-sm text-text-3 tabular-nums">{statusLine(status)}</p>
              )}
            </li>
            {otherAccount && (
              <SettingsRow
                label="Erase and switch"
                icon={ArrowLeftRight}
                onClick={() => openSignOut('switch')}
              />
            )}
            <SettingsRow
              label="Sign out"
              icon={LogOut}
              onClick={otherAccount ? leave : () => openSignOut('choose')}
            />
          </>
        )}
      </ul>
      {/* Outside the list, so a sheet can close after the rows have changed. */}
      <SignInSheet {...signIn} onClose={() => setSignIn((sheet) => ({ ...sheet, open: false }))} />
      <SignOutSheet
        {...signOut}
        onClose={() => setSignOut((sheet) => ({ ...sheet, open: false }))}
      />
    </section>
  );
}
