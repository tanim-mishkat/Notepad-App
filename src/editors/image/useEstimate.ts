import { MADE_DELAY_MS, useMade } from '../../ui/useMade';
import { processImage, type Edits, type ImageError, type Output, type Result } from './engine';

export const ESTIMATE_DELAY_MS = MADE_DELAY_MS;

/** A result with what it was made for. */
export interface Made {
  result: Result;
  output: Output;
}

export type Estimate =
  | { status: 'idle' | 'busy' }
  | ({ status: 'done' } & Made)
  | { status: 'failed'; error: ImageError };

const read = (key: string) => JSON.parse(key) as [Edits, Output];

/**
 * The real result of `edits` and `output`, made again whenever they change. A newer run
 * aborts the one before it; leaving, or `active` turning false, aborts too.
 */
export function useEstimate(blob: Blob, edits: Edits, output: Output | null, active: boolean) {
  const key = active && output ? JSON.stringify([edits, output]) : '';
  const { made, held, ready } = useMade(blob, key, JSON.stringify(edits), (wanted, signal) =>
    processImage(blob, ...read(wanted), signal),
  );
  const estimate: Estimate =
    made.status === 'done'
      ? { status: 'done', result: made.value, output: read(key)[1] }
      : made.status === 'failed'
        ? { status: 'failed', error: made.error as ImageError }
        : made;
  /** The last result of these edits, to stay in view while the next one is made. */
  const last: Made | undefined = held && { result: held.value, output: read(held.key)[1] };
  return { estimate, held: last, ready };
}
