import { useCallback, useEffect, useRef, useState } from 'react';
import { processImage, type Edits, type ImageError, type Output, type Result } from './engine';

/** Time for a slider or a typed number to settle before the engine starts. */
export const ESTIMATE_DELAY_MS = 250;

export type Estimate =
  | { status: 'idle' | 'busy' }
  | { status: 'done'; result: Result }
  | { status: 'failed'; error: ImageError };

type Settled = { key: string } & (
  { status: 'done'; result: Result } | { status: 'failed'; error: ImageError }
);

/**
 * The real result of `edits` and `output`, made again whenever they change. A newer run
 * aborts the one before it; leaving, or `active` turning false, aborts too.
 */
export function useEstimate(blob: Blob, edits: Edits, output: Output | null, active: boolean) {
  const [settled, setSettled] = useState<Settled>();
  const run = useRef<{ key: string; result: Promise<Result> }>(undefined);
  const started = useRef(false);
  const key = active && output ? JSON.stringify([edits, output]) : '';

  useEffect(() => {
    // The same choice again needs no second run.
    if (!key || run.current?.key === key) return;
    const controller = new AbortController();
    const { signal } = controller;
    const [nextEdits, nextOutput] = JSON.parse(key) as [Edits, Output];
    // The first run has nothing to wait for.
    const delay = started.current ? ESTIMATE_DELAY_MS : 0;
    started.current = true;
    let finished = false;
    const result = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, delay);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(signal.reason);
      });
    }).then(() => processImage(blob, nextEdits, nextOutput, signal));
    run.current = { key, result };
    const settle = (next: Settled) => {
      if (signal.aborted) return;
      finished = true;
      setSettled(next);
    };
    result.then(
      (value) => settle({ key, status: 'done', result: value }),
      (error: ImageError) => settle({ key, status: 'failed', error }),
    );
    return () => {
      controller.abort();
      // A finished run stays, to be shown and saved again without a second encode.
      if (!finished && run.current?.result === result) run.current = undefined;
    };
  }, [blob, key]);

  const estimate: Estimate = !key
    ? { status: 'idle' }
    : settled?.key === key
      ? settled
      : { status: 'busy' };

  /** The current run, finished or not. Rejects if it failed or there is nothing to run. */
  const ready = useCallback(
    () => run.current?.result ?? Promise.reject(new Error('Nothing to save')),
    [],
  );
  return { estimate, ready };
}
