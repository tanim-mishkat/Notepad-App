/** Dates and times are numbers with a date format. */
export type CellValue = string | number | boolean | null;

export interface Cell {
  value: CellValue;
  /** Without the leading `=`. */
  formula?: string;
  /** Number format code, e.g. `0.00` or `yyyy-mm-dd`. */
  format?: string;
  /** `#DIV/0!` and the like; `value` is then null. */
  error?: string;
  /**
   * The imported formula cannot be evaluated here: `value` and `error` are the ones the file
   * held, and are never recalculated. The formula is written back as it is.
   */
  unsupported?: true;
  /** A legacy array formula: the range it fills, e.g. `A1:A3`. */
  array?: string;
}

/** Inclusive, zero based. */
export interface Range {
  r0: number;
  c0: number;
  r1: number;
  c1: number;
}

/**
 * Sparse cells in blocks of rows, so that an edit copies one block and versions share the
 * rest. Read with `getCell` and `eachCell`.
 */
export type Cells = Map<number, Map<number, Cell>>;

export interface Sheet {
  name: string;
  /** Extent in use: every cell lies inside it. */
  rows: number;
  cols: number;
  cells: Cells;
  /** Pixels, by column. */
  colWidths?: Record<number, number>;
  /** Pixels, by row. */
  rowHeights?: Record<number, number>;
  hiddenRows?: number[];
  hiddenCols?: number[];
  /** The lines and fields of a delimited file, blank ones at the end included. */
  padded?: { rows: number; cols: number };
  merges?: Range[];
  frozenRows?: number;
  frozenCols?: number;
  hidden?: boolean;
}

/** Plain data only, so that it can be sent to and from a worker. */
export interface Workbook {
  sheets: Sheet[];
  date1904?: boolean;
}

export const MAX_ROWS = 1_048_576;
export const MAX_COLS = 16_384;
/** Larger files are refused before they are read. */
export const MAX_FILE_BYTES = 30 * 2 ** 20;
/**
 * Cells a workbook read from a file can hold. The largest need about 1 GB to read, so devices
 * that do not say they have 8 GB get fewer.
 */
export const MAX_CELLS =
  ((globalThis.navigator as { deviceMemory?: number } | undefined)?.deviceMemory ?? 0) >= 8
    ? 500_000
    : 200_000;

export type WriteFormat = 'xlsx' | 'xls' | 'ods' | 'csv' | 'tsv' | 'json' | 'html';

export interface WriteOptions {
  /** The sheet for one-sheet formats; the first visible one by default. */
  sheet?: number;
}

const MESSAGES = {
  unreadable: 'Could not read this spreadsheet',
  'password-protected': 'This spreadsheet is password-protected. Remove the password first',
  'too-large': 'Spreadsheet too large for this app',
  unsupported: 'This kind of spreadsheet is not supported',
  invalid: 'That cannot be done to this spreadsheet',
};

export type SheetErrorCode = keyof typeof MESSAGES;

/** The only error the engine throws, besides `AbortError`. Its message can be shown as it is. */
export class SheetError extends Error {
  readonly code: SheetErrorCode;

  constructor(code: SheetErrorCode, message: string = MESSAGES[code]) {
    super(message);
    this.name = 'SheetError';
    this.code = code;
  }
}

export const abortError = () => new DOMException('The operation was aborted.', 'AbortError');

/** `signal.throwIfAborted()`, which Safari has only from 15.4. */
export function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw abortError();
}
