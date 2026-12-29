import { readBook, writeBook } from './io';
import { SheetError } from './types';
import type { SheetErrorCode, Workbook, WriteFormat, WriteOptions } from './types';

export type Job =
  | { op: 'read'; file: Blob; name: string }
  | { op: 'write'; book: Workbook; format: WriteFormat; options?: WriteOptions };

/** `lock` is the name of a lock this worker holds while it lives, where locks exist. */
export type Reply =
  | { lock: string | null }
  | { result: Workbook | Blob }
  | { error: SheetErrorCode; message: string };

const reply = (message: Reply) => self.postMessage(message);

self.onmessage = async ({ data }: MessageEvent<Job>) => {
  try {
    reply({
      result:
        data.op === 'read'
          ? await readBook(await data.file.arrayBuffer(), data.name)
          : await writeBook(data.book, data.format, data.options),
    });
  } catch (error) {
    const known =
      error instanceof SheetError
        ? error
        : // Running out of memory is the likeliest of the rest.
          new SheetError(error instanceof RangeError ? 'too-large' : 'unreadable');
    reply({ error: known.code, message: known.message });
  }
};
self.onmessageerror = () =>
  reply({ error: 'unreadable', message: new SheetError('unreadable').message });

// The first reply tells apart a worker that cannot start from one that dies at work.
const lock = `sheet-worker-${Math.random()}`;
if (navigator.locks) {
  navigator.locks
    .request(lock, () => {
      reply({ lock });
      // Never released: the page gets the lock only when this worker is gone.
      return new Promise<never>(() => {});
    })
    .catch(() => reply({ lock: null }));
} else {
  reply({ lock: null });
}
