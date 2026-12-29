// Several files out of one: the loop that makes and keeps them, one at a time.
import type { Item } from '../../db';
import { errorMessage, isQuotaError } from '../../files/errors';
import type { RunProgress, RunResult } from '../run';
import { refusal } from './tools';

export interface Job {
  /** The file name of what it makes. */
  name: string;
  make: (signal: AbortSignal) => Promise<Blob>;
}

/**
 * Makes each file and keeps it. One that fails is reported and the rest go on; a full disk
 * ends the run, since nothing after it could be kept either.
 */
export async function runMany(
  jobs: Job[],
  keep: (name: string, blob: Blob) => Promise<Item>,
  onProgress: (progress: RunProgress) => void,
  signal: AbortSignal,
): Promise<RunResult> {
  const result: RunResult = { saved: [], failed: [], total: jobs.length, cancelled: false };
  for (const [done, { name, make }] of jobs.entries()) {
    if (signal.aborted) break;
    onProgress({ done, total: jobs.length, current: name });
    try {
      const blob = await make(signal);
      if (signal.aborted) break;
      result.saved.push(await keep(name, blob));
    } catch (error) {
      if (signal.aborted || (error as Error).name === 'AbortError') break;
      result.failed.push({ name, message: errorMessage(error, 'Could not make this file.') });
      // Neither would any later one be: the file itself cannot be written, or there is no room.
      if (isQuotaError(error) || refusal(error)) break;
    }
  }
  result.cancelled = signal.aborted && result.saved.length + result.failed.length < jobs.length;
  return result;
}
