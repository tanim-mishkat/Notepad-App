import { useEffect, useRef, useState } from 'react';

/** Time for a slider or a typed number to settle before the work starts. */
export const MADE_DELAY_MS = 250;

export type Made<T> =
  { status: 'idle' | 'busy' } | { status: 'done'; value: T } | { status: 'failed'; error: Error };

type Settled<T> = { source: unknown; key: string; group: string } & (
  { status: 'done'; value: T } | { status: 'failed'; error: Error }
);

interface Run<T> {
  source: unknown;
  key: string;
  result: Promise<T>;
}

/**
 * The real result of what is chosen, made again whenever `source` or `key` changes; an empty
 * key asks for nothing. A newer run aborts the one before it, and so does leaving. `group`
 * says which results are of the same thing, so the last can stay in view while the next is made.
 */
export function useMade<T>(
  source: unknown,
  key: string,
  group: string,
  make: (key: string, signal: AbortSignal) => Promise<T>,
) {
  const [settled, setSettled] = useState<Settled<T>>();
  const run = useRef<Run<T>>(undefined);
  const started = useRef(false);
  const latest = useRef(make);
  useEffect(() => {
    latest.current = make;
  });

  const current = settled && settled.source === source && settled.key === key ? settled : undefined;
  // A failure is not kept past another choice or closing: asking again tries again.
  if (settled?.status === 'failed' && !current) setSettled(undefined);
  const done = current?.status === 'done';

  useEffect(() => {
    // A result still in hand is not made a second time.
    if (!key || done) return;
    const controller = new AbortController();
    const { signal } = controller;
    // The first run has nothing to wait for.
    const delay = started.current ? MADE_DELAY_MS : 0;
    started.current = true;
    let finished = false;
    const result = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, delay);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(signal.reason);
      });
    }).then(() => latest.current(key, signal));
    const mine: Run<T> = { source, key, result };
    run.current = mine;
    const base = { source, key, group };
    result.then(
      (value) => {
        if (signal.aborted) return;
        finished = true;
        setSettled({ ...base, status: 'done', value });
      },
      (error: Error) => {
        if (signal.aborted) return;
        setSettled({ ...base, status: 'failed', error });
      },
    );
    return () => {
      if (run.current === mine) run.current = undefined;
      if (!finished) controller.abort();
    };
    // `group` goes with the key it was given with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, key, done]);

  const made: Made<T> = !key ? { status: 'idle' } : (current ?? { status: 'busy' });
  /** The last result of this group, with the key it was made for. */
  const held =
    settled && settled.status === 'done' && settled.source === source && settled.group === group
      ? { value: settled.value, key: settled.key }
      : undefined;

  /** What is chosen now, made or being made. Rejects if it failed or there is none. */
  const ready = (): Promise<T> =>
    current?.status === 'done'
      ? Promise.resolve(current.value)
      : key && run.current?.key === key && run.current.source === source
        ? run.current.result
        : Promise.reject(new Error('Nothing to save'));

  return { made, held, ready };
}
