import { useEffect, useState, type ReactNode } from 'react';
import { getBlob, MAX_UPLOAD_BYTES, type Item } from '../db';
import { isSyncConfigured } from '../sync/config';
import { useSyncStatus } from '../sync/status';
import Button from '../ui/Button';
import { fetchBlob, fetchProblem, TOO_LARGE_ELSEWHERE } from './syncControl';

type State =
  | { status: 'loading' | 'downloading' | 'elsewhere' }
  | { status: 'failed'; message: string }
  | { status: 'ready'; blob: Blob | undefined };

interface Props {
  item: Item;
  /** Gets no blob when there are no bytes to show and none to fetch. */
  children: (blob: Blob | undefined) => ReactNode;
}

/** Renders once the item's bytes are on this device, downloading them if needed. */
export default function WithBlob({ item: { id, size }, children }: Props) {
  const [state, setState] = useState<State>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    const show = (next: State) => active && setState(next);
    void (async () => {
      let blob = await getBlob(id).catch(() => undefined);
      if (!blob && size > 0 && isSyncConfigured) {
        if (size > MAX_UPLOAD_BYTES) return show({ status: 'elsewhere' });
        show({ status: 'downloading' });
        try {
          blob = await fetchBlob(id);
        } catch (error) {
          return show({ status: 'failed', message: fetchProblem(error) });
        }
      }
      show({ status: 'ready', blob });
    })();
    return () => {
      active = false;
    };
  }, [id, size, attempt]);

  // A sync means there is a connection again, or brings the file's new place.
  useEffect(() => {
    if (state.status !== 'failed') return;
    return useSyncStatus.subscribe((now, before) => {
      if (now.state === 'synced' && before.state !== 'synced') setAttempt((count) => count + 1);
    });
  }, [state.status]);

  if (state.status === 'ready') return children(state.blob);
  if (state.status === 'loading') return null;
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 p-4 text-center">
      <p role="status" className="text-sm text-text-2">
        {state.status === 'failed'
          ? state.message
          : state.status === 'elsewhere'
            ? TOO_LARGE_ELSEWHERE
            : 'Downloading…'}
      </p>
      {state.status === 'failed' && (
        <Button
          variant="secondary"
          onClick={() => {
            setState({ status: 'downloading' });
            setAttempt((count) => count + 1);
          }}
        >
          Try again
        </Button>
      )}
    </div>
  );
}
