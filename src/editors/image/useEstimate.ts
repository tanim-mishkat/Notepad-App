import { useEffect, useRef, useState } from 'react';
import { processImage, type Edits, type ImageError, type Output, type Result } from './engine';

/** Time for a slider or a typed number to settle before the engine starts. */
export const ESTIMATE_DELAY_MS = 250;

/** A result with what it was made for. */
export interface Made {
  result: Result;
  output: Output;
}

export type Estimate =
  | { status: 'idle' | 'busy' }
  | ({ status: 'done' } & Made)
  | { status: 'failed'; error: ImageError };

type Settled = { blob: Blob; key: string; edits: string } & (
  ({ status: 'done' } & Made) | { status: 'failed'; error: ImageError }
);

interface Run {
  blob: Blob;
  key: string;
  result: Promise<Result>;
}

/**
 * The real result of `edits` and `output`, made again whenever they change. A newer run
 * aborts the one before it; leaving, or `active` turning false, aborts too.
 */
export function useEstimate(blob: Blob, edits: Edits, output: Output | null, active: boolean) {
  const [settled, setSettled] = useState<Settled>();
  const run = useRef<Run>(undefined);
  const started = useRef(false);
  const editsKey = JSON.stringify(edits);
  const key = active && output ? JSON.stringify([edits, output]) : '';

  // A failure is not kept past closing: opening again tries again.
  if (!key && settled?.status === 'failed') setSettled(undefined);

  useEffect(() => {
    // The same choice again needs no second run.
    if (!key || (run.current?.key === key && run.current.blob === blob)) return;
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
    const mine: Run = { blob, key, result };
    run.current = mine;
    const base = { blob, key, edits: JSON.stringify(nextEdits) };
    result.then(
      (value) => {
        if (signal.aborted) return;
        finished = true;
        setSettled({ ...base, status: 'done', result: value, output: nextOutput });
      },
      (error: ImageError) => {
        if (signal.aborted) return;
        // Only a result is worth keeping; a failure is run again when asked again.
        if (run.current === mine) run.current = undefined;
        setSettled({ ...base, status: 'failed', error });
      },
    );
    return () => {
      controller.abort();
      // A finished run stays, to be shown and saved again without a second encode.
      if (!finished && run.current === mine) run.current = undefined;
    };
  }, [blob, key]);

  const current = settled?.blob === blob && settled.key === key ? settled : undefined;
  const estimate: Estimate = !key ? { status: 'idle' } : (current ?? { status: 'busy' });
  /** The last result of these edits, to stay in view while the next one is made. */
  const held: Made | undefined =
    settled?.status === 'done' && settled.blob === blob && settled.edits === editsKey
      ? settled
      : undefined;

  /** The run of what is chosen now, finished or not. Rejects if it failed or there is none. */
  const ready = () =>
    run.current?.key === key && run.current.blob === blob && key
      ? run.current.result
      : Promise.reject(new Error('Nothing to save'));

  return { estimate, held, ready };
}
