// @vitest-environment node
// jsdom's Blob cannot be structured-cloned into fake-indexeddb; Node's can.
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createItem, db, getBlob, getItem, listChildren, type Item } from '../../db';
import type * as Db from '../../db';
import { imagesOf, runBatch, type BatchOptions, type BatchProgress } from './batch';
import type * as Engine from './engine';
import { ImageError } from './engine';

const engine = vi.hoisted(() => ({ probe: vi.fn(), processImage: vi.fn() }));
vi.mock('./engine', async (original) => ({ ...(await original<typeof Engine>()), ...engine }));

const store = vi.hoisted(() => ({ createItem: vi.fn(), real: undefined as unknown }));
vi.mock('../../db', async (original) => {
  const real = await original<typeof Db>();
  store.real = real.createItem;
  return { ...real, createItem: store.createItem };
});

const jpeg = { format: 'jpeg', quality: 0.82 } as const;
const out = () => ({ blob: new Blob(['smaller']), width: 4, height: 3, scaled: false });
const image = (name: string, parentId: string | null = null) =>
  createItem({ kind: 'image', name, parentId, blob: new Blob([`bytes of ${name}`]) });

async function run(
  items: Item[],
  options: BatchOptions = { output: jpeg },
  signal = new AbortController().signal,
) {
  const progress: BatchProgress[] = [];
  const result = await runBatch(items, options, (step) => progress.push(step), signal);
  return { result, progress };
}

beforeEach(async () => {
  vi.clearAllMocks();
  store.createItem.mockImplementation(store.real as typeof createItem);
  engine.processImage.mockImplementation(async () => out());
  engine.probe.mockResolvedValue({ width: 400, height: 300, format: 'jpeg', animated: false });
  await Promise.all(db.tables.map((table) => table.clear()));
});

describe('runBatch', () => {
  it('saves a copy beside each image and leaves everything else alone', async () => {
    const folder = await createItem({ kind: 'folder', name: 'Trip' });
    const a = await image('a.png', folder.id);
    const note = await createItem({ kind: 'note', name: 'Plan', content: 'x' });
    const b = await image('b.heic');
    const all = [a, note, b];
    expect(imagesOf(all)).toEqual([a, b]);

    const { result, progress } = await run(all);

    expect(progress).toEqual([
      { done: 0, total: 2, current: 'a.png' },
      { done: 1, total: 2, current: 'b.heic' },
    ]);
    expect(result).toMatchObject({ failed: [], total: 2, cancelled: false });
    expect(result.saved.map(({ name, parentId, kind }) => [name, parentId, kind])).toEqual([
      ['a (edited).jpg', folder.id, 'image'],
      ['b (edited).jpg', null, 'image'],
    ]);
    expect(await (await getBlob(result.saved[0]!.id))!.text()).toBe('smaller');
    expect(engine.processImage).toHaveBeenCalledTimes(2);
    const [blob, edits, output, signal] = engine.processImage.mock.calls[0]!;
    expect([await (blob as Blob).text(), edits, output]).toEqual(['bytes of a.png', {}, jpeg]);
    expect(signal).toBeInstanceOf(AbortSignal);
    // The originals are as they were, bytes included.
    for (const original of all) expect(await getItem(original.id)).toEqual(original);
    expect(await (await getBlob(a.id))!.text()).toBe('bytes of a.png');
    expect(await listChildren(folder.id)).toHaveLength(2);
  });

  it('reports a file that fails and goes on with the rest', async () => {
    const items = [await image('a.jpg'), await image('bad.jpg'), await image('c.jpg')];
    engine.processImage
      .mockResolvedValueOnce(out())
      .mockRejectedValueOnce(new ImageError('unreadable'));

    const { result, progress } = await run(items);

    expect(progress.map(({ done }) => done)).toEqual([0, 1, 2]);
    expect(result.saved.map(({ name }) => name)).toEqual(['a (edited).jpg', 'c (edited).jpg']);
    expect(result.failed).toEqual([{ name: 'bad.jpg', message: 'Could not read this image.' }]);
    expect(result.cancelled).toBe(false);
  });

  it('stops when cancelled and keeps what is saved', async () => {
    const items = [await image('a.jpg'), await image('b.jpg'), await image('c.jpg')];
    const controller = new AbortController();
    engine.processImage.mockResolvedValueOnce(out()).mockImplementationOnce(async () => {
      controller.abort();
      throw new DOMException('The operation was aborted.', 'AbortError');
    });

    const { result } = await run(items, { output: jpeg }, controller.signal);

    expect(engine.processImage).toHaveBeenCalledTimes(2);
    expect(result.saved.map(({ name }) => name)).toEqual(['a (edited).jpg']);
    expect(result).toMatchObject({ failed: [], total: 3, cancelled: true });
  });

  it('does nothing when cancelled before it starts', async () => {
    const controller = new AbortController();
    controller.abort();
    const { result, progress } = await run(
      [await image('a.jpg')],
      { output: jpeg },
      controller.signal,
    );
    expect(engine.processImage).not.toHaveBeenCalled();
    expect([progress, result.saved, result.cancelled]).toEqual([[], [], true]);
  });

  it('reduces only pictures larger than the longest side', async () => {
    const items = [await image('big.jpg'), await image('small.jpg')];
    engine.probe
      .mockResolvedValueOnce({ width: 3000, height: 4000, format: 'jpeg', animated: false })
      .mockResolvedValueOnce({ width: 800, height: 600, format: 'jpeg', animated: false });
    const output = { format: 'webp', maxBytes: 512_000 } as const;

    const { result } = await run(items, { output, maxSide: 1920 });

    expect(engine.processImage.mock.calls.map(([, edits, sent]) => [edits, sent])).toEqual([
      [{ resize: { width: 1440, height: 1920 } }, output],
      [{}, output],
    ]);
    expect(result.saved.map(({ name, mime }) => [name, mime])).toEqual([
      ['big (edited).webp', 'image/webp'],
      ['small (edited).webp', 'image/webp'],
    ]);
  });

  it('ends when storage is full, since nothing more can be saved', async () => {
    const items = [await image('a.jpg'), await image('b.jpg'), await image('c.jpg')];
    store.createItem.mockImplementation(async (input) => {
      if (input.name === 'b (edited).jpg') throw new DOMException('full', 'QuotaExceededError');
      return (store.real as typeof createItem)(input);
    });

    const { result } = await run(items);

    expect(engine.processImage).toHaveBeenCalledTimes(2);
    expect(result.saved).toHaveLength(1);
    expect(result.failed).toEqual([
      { name: 'b.jpg', message: 'Storage is full. Delete some files and try again.' },
    ]);
  });

  it('says so for an image whose bytes are not on this device', async () => {
    const empty = await createItem({ kind: 'image', name: 'empty.png' });
    const { result } = await run([empty, await image('a.jpg')]);
    expect(result.failed).toEqual([
      { name: 'empty.png', message: 'This file is empty. Import it again.' },
    ]);
    expect(result.saved).toHaveLength(1);
  });
});
