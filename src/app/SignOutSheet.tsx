import { useLiveQuery } from 'dexie-react-hooks';
import { LogOut, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { countDrafts, countNotInCloud } from '../db';
import Confirm from '../files/Confirm';
import { toastError } from '../files/errors';
import ActionList from '../ui/ActionList';
import Sheet from '../ui/Sheet';
import { useSingleFlight } from '../ui/useSingleFlight';
import { loadSync } from './syncControl';

/** `switch` erases this device for the account that is already signed in. */
export type SignOutStart = 'choose' | 'switch';

interface ContentProps {
  start: SignOutStart;
  onClose: () => void;
}

function Content({ start, onClose }: ContentProps) {
  const [view, setView] = useState<SignOutStart | 'erase'>(start);
  const [busy, setBusy] = useState(false);
  const once = useSingleFlight();
  const notInCloud = useLiveQuery(countNotInCloud);
  // Drafts are kept outside the database, and erasing drops them too.
  const unsaved = notInCloud === undefined ? undefined : notInCloud + countDrafts();

  const run = (fallback: string, task: (sync: Awaited<ReturnType<typeof loadSync>>) => unknown) =>
    once(async () => {
      setBusy(true);
      try {
        await task(await loadSync());
      } catch (error) {
        toastError(error, fallback);
      }
      onClose();
    });

  const signOut = (erase: boolean) =>
    run('Could not sign out, so try again.', (sync) => sync.signOut({ erase }));

  if (view === 'choose') {
    return (
      <ActionList
        actions={[
          {
            label: 'Sign out',
            hint: 'Files stay on this device.',
            icon: LogOut,
            disabled: busy,
            onClick: () => signOut(false),
          },
          {
            label: 'Sign out and erase this device',
            icon: Trash2,
            disabled: busy,
            onClick: () => setView('erase'),
          },
        ]}
      />
    );
  }

  return (
    <Confirm
      title={
        view === 'erase'
          ? 'Erase this device and sign out?'
          : 'Erase this device and switch account?'
      }
      message={
        unsaved
          ? `${unsaved} ${unsaved === 1 ? 'item is' : 'items are'} only on this device and will be deleted.`
          : undefined
      }
      confirmLabel="Erase"
      loading={busy || unsaved === undefined}
      onCancel={onClose}
      onConfirm={() =>
        view === 'erase'
          ? signOut(true)
          : run('Could not erase this device, so try again.', (sync) => sync.eraseAndSwitch())
      }
    />
  );
}

interface Props extends ContentProps {
  open: boolean;
  /** Changes on each opening; 0 before the first. */
  id: number;
}

export default function SignOutSheet({ open, id, start, onClose }: Props) {
  return (
    <Sheet open={open} onClose={onClose} label="Sign out">
      {id > 0 && <Content key={id} start={start} onClose={onClose} />}
    </Sheet>
  );
}
