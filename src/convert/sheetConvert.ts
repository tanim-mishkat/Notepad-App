import { read, write, type WriteFormat } from '../editors/sheet/engine';
import type { Convert } from './registry';

/** A spreadsheet of the format `from`, written as another. */
export const sheetTo =
  (from: string, to: WriteFormat): Convert =>
  async (input, name) =>
    write(await read(input, `${name}.${from}`), to);
