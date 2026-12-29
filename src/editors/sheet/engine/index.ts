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
/** Many times what the largest workbook takes: only a damaged or hostile file gets here. */
const WORK_TIMEOUT = 60_000;

const noWorker = () =>
  new SheetError('unsupported', 'Spreadsheets cannot be opened or saved in this browser');

/**
 * Files are only ever read and written in a worker, which can be stopped. Each job has its own,
 * so that one that hangs or dies takes nothing with it.
 */
function inWorker<T>(job: Job, signal?: AbortSignal): Promise<T> {
  let worker: Worker;
  try {
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return Promise.reject(noWorker());
  }
  // Ends the wait for the worker's lock.
  const watch = new AbortController();
  let abort: () => void;
  let timer: ReturnType<typeof setTimeout>;
  return new Promise<T>((resolve, reject) => {
    let started = false;
    abort = () => reject(abortError());
    signal?.addEventListener('abort', abort);
    timer = setTimeout(() => reject(noWorker()), READY_TIMEOUT);
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      if ('lock' in data) {
        clearTimeout(timer);
        try {
          worker.postMessage(job);
        } catch {
          reject(new SheetError('too-large'));
          return;
        }
        started = true;
        const slow = `This file took too long to ${job.op === 'read' ? 'open' : 'save'}`;
        timer = setTimeout(() => reject(new SheetError('too-large', slow)), WORK_TIMEOUT);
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
      reject(started ? new SheetError('too-large') : noWorker());
    };
  }).finally(() => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    watch.abort();
    worker.terminate();
  });
}

/** Reads xlsx, xls, ods, csv and tsv, told apart by content and then by `name`. */
export async function read(file: Blob, name: string, signal?: AbortSignal): Promise<Workbook> {
  throwIfAborted(signal);
  if (file.size > MAX_FILE_BYTES) throw new SheetError('too-large');
  const book = await inWorker<Workbook>({ op: 'read', file, name }, signal);
  throwIfAborted(signal);
  return book;
}

export const write = (book: Workbook, format: WriteFormat, options?: WriteOptions): Promise<Blob> =>
  inWorker<Blob>({ op: 'write', book, format, options });
