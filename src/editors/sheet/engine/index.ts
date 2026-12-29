// The spreadsheet engine. Everything runs on the device. Reading and writing files happen in
// a worker; editing and recalculation are pure functions for the main thread.

import { recalc as recalculate } from './calc';
import { abortError, MAX_FILE_BYTES, SheetError, throwIfAborted } from './types';
import type { Workbook, WriteFormat, WriteOptions } from './types';
import type { Job, Reply } from './worker';

export { eachCell, extent, getCell } from './cells';
export {
  addSheet,
  clearRange,
  deleteCols,
  deleteRows,
  deleteSheet,
  emptyWorkbook,
  fill,
  insertCols,
  insertRows,
  moveSheet,
  pasteCells,
  renameSheet,
  setCell,
  setColWidth,
  sheetNameProblem,
  sortRange,
} from './edit';
export { display, inputOf } from './format';
export { cellName, colName } from './refs';
export { MAX_COLS, MAX_ROWS, SheetError } from './types';
export type {
  Cell,
  Cells,
  CellValue,
  Range,
  Sheet,
  SheetErrorCode,
  Workbook,
  WriteFormat,
  WriteOptions,
} from './types';

/** Recalculates every formula, the volatile `TODAY` and `NOW` among them. */
export const recalc = (book: Workbook): Workbook => recalculate(book);

/** A worker that has not started by now is given up on. */
const READY_TIMEOUT = 10_000;

/** Resolves `null` if no worker could be started here, or given the job. */
function inWorker<T>(job: Job, signal?: AbortSignal): Promise<T | null> {
  if (typeof Worker === 'undefined') return Promise.resolve(null);
  let worker: Worker;
  try {
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return Promise.resolve(null);
  }
  // Ends the wait for the worker's lock.
  const watch = new AbortController();
  let abort: () => void;
  let timer: ReturnType<typeof setTimeout>;
  return new Promise<T | null>((resolve, reject) => {
    let started = false;
    abort = () => reject(abortError());
    signal?.addEventListener('abort', abort);
    timer = setTimeout(() => resolve(null), READY_TIMEOUT);
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      if ('lock' in data) {
        clearTimeout(timer);
        try {
          worker.postMessage(job);
        } catch {
          resolve(null);
          return;
        }
        started = true;
        // Granted only once the worker is gone, even if it went without a word.
        if (data.lock) {
          navigator.locks
            ?.request(data.lock, { signal: watch.signal }, () =>
              reject(new SheetError('too-large')),
            )
            .catch(() => {});
        }
      } else if ('result' in data) {
        resolve(data.result as T);
      } else {
        reject(new SheetError(data.error, data.message));
      }
    };
    // A reply that cannot be read back: in practice, no memory left for it.
    worker.onmessageerror = () => reject(new SheetError('too-large'));
    worker.onerror = (event) => {
      event.preventDefault();
      // After the start, only running out of memory ends it this way.
      if (started) reject(new SheetError('too-large'));
      else resolve(null);
    };
  }).finally(() => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    watch.abort();
    worker.terminate();
  });
}

/** Without a worker the same code runs here, fetched only then. */
async function here<T>(run: (io: typeof import('./io')) => Promise<T>): Promise<T> {
  const io = await import('./io');
  try {
    return await run(io);
  } catch (error) {
    if (error instanceof SheetError) throw error;
    throw new SheetError(error instanceof RangeError ? 'too-large' : 'unreadable');
  }
}

/** Reads xlsx, xls, ods, csv and tsv, told apart by content and then by `name`. */
export async function read(file: Blob, name: string, signal?: AbortSignal): Promise<Workbook> {
  throwIfAborted(signal);
  if (file.size > MAX_FILE_BYTES) throw new SheetError('too-large');
  const book =
    (await inWorker<Workbook>({ op: 'read', file, name }, signal)) ??
    (await here(async (io) => io.readBook(await file.arrayBuffer(), name)));
  throwIfAborted(signal);
  return book;
}

export async function write(
  book: Workbook,
  format: WriteFormat,
  options?: WriteOptions,
): Promise<Blob> {
  return (
    (await inWorker<Blob>({ op: 'write', book, format, options })) ??
    here((io) => io.writeBook(book, format, options))
  );
}
