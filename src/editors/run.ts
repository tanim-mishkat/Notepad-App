// A run that makes several files, one after another: what it reports while and after.
import type { Item } from '../db';

export interface RunProgress {
  /** Files finished, saved or not. */
  done: number;
  total: number;
  /** Name of the one being worked on. */
  current: string;
}

export interface RunResult {
  saved: Item[];
  failed: { name: string; message: string }[];
  total: number;
  cancelled: boolean;
}

export type RunPhase =
  | { name: 'setup' }
  | { name: 'running'; progress: RunProgress }
  | { name: 'done'; result: RunResult };

/** "3 of 24": the one a run is on. */
export const runCount = ({ done, total }: RunProgress) =>
  `${Math.min(done + 1, total)} of ${total}`;
