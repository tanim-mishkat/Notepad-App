import { describe, expect, it, vi } from 'vitest';
import type { Item } from '../../db';
import { runMany, type Job } from './many';

const job = (name: string, make: Job['make'] = async () => new Blob([name])): Job => ({
  name,
  make,
});
const keep = vi.fn(async (name: string) => ({ id: name, name }) as Item);
const quota = () => Object.assign(new Error('full'), { name: 'QuotaExceededError' });
const pdfError = (code: string, message: string) =>
  Object.assign(new Error(message), { name: 'PdfError', code });

describe('runMany', () => {
  it('makes and keeps each file in turn, saying where it is', async () => {
    const progress = vi.fn();
    const result = await runMany(
      [job('a p1.jpg'), job('a p2.jpg')],
      keep,
      progress,
      new AbortController().signal,
    );
    expect(result).toMatchObject({ total: 2, failed: [], cancelled: false });
    expect(result.saved.map((item) => item.name)).toEqual(['a p1.jpg', 'a p2.jpg']);
    expect(progress.mock.calls.map(([p]) => p)).toEqual([
      { done: 0, total: 2, current: 'a p1.jpg' },
      { done: 1, total: 2, current: 'a p2.jpg' },
    ]);
  });

  it('goes on after one that fails, and says which and why', async () => {
    const result = await runMany(
      [
        job('1'),
        job('2', async () => {
          throw pdfError('too-large', 'PDF too large for this device');
        }),
        job('3'),
      ],
      keep,
      () => {},
      new AbortController().signal,
    );
    expect(result.saved).toHaveLength(2);
    expect(result.failed).toEqual([{ name: '2', message: 'PDF too large for this device.' }]);
    expect(result.cancelled).toBe(false);
  });

  it('stops at a full disk, and at a file that cannot be written at all', async () => {
    const full = vi.fn(async (name: string) => {
      if (name === '2') throw quota();
      return { id: name, name } as Item;
    });
    const stopped = await runMany(
      [job('1'), job('2'), job('3')],
      full,
      () => {},
      new AbortController().signal,
    );
    expect(stopped.saved).toHaveLength(1);
    expect(stopped.failed).toEqual([
      { name: '2', message: 'Storage is full. Delete some files and try again.' },
    ]);
    expect(full).toHaveBeenCalledTimes(2);

    const make = vi.fn(async () => {
      throw pdfError('protected', 'This PDF is protected and cannot be changed');
    });
    const locked = await runMany(
      [job('1', make), job('2', make)],
      keep,
      () => {},
      new AbortController().signal,
    );
    expect(make).toHaveBeenCalledTimes(1);
    expect(locked.failed).toHaveLength(1);
  });

  it('keeps what was made before a cancel, and nothing after', async () => {
    const controller = new AbortController();
    const kept = vi.fn(async (name: string) => ({ id: name, name }) as Item);
    const result = await runMany(
      [
        job('1'),
        job('2', async (signal) => {
          controller.abort();
          expect(signal.aborted).toBe(true);
          return new Blob();
        }),
        job('3'),
      ],
      kept,
      () => {},
      controller.signal,
    );
    expect(kept).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ cancelled: true, failed: [] });
    expect(result.saved).toHaveLength(1);
  });

  it('does not call a cancelled job a failure', async () => {
    const controller = new AbortController();
    const result = await runMany(
      [
        job('1', async () => {
          controller.abort();
          throw Object.assign(new Error('stopped'), { name: 'AbortError' });
        }),
      ],
      keep,
      () => {},
      controller.signal,
    );
    expect(result).toMatchObject({ saved: [], failed: [], cancelled: true });
  });
});
