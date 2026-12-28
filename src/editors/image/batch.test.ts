// @vitest-environment node
// jsdom's Blob cannot be structured-cloned into fake-indexeddb; Node's can.
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createItem, db, getBlob, getItem, listChildren, trashItems, type Item } from '../../db';
import type * as Db from '../../db';
import { countAnimated, imagesOf, runBatch, type BatchOptions, type BatchProgress } from './batch';
import { saveBeside } from './save';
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

const sync = vi.hoisted(() => ({ on: false, fetchBlob: vi.fn() }));
vi.mock('../../sync/config', () => ({
  get isSyncConfigured() {
    return sync.on;
  },
}));
vi.mock('../../app/syncControl', () => ({
  fetchBlob: sync.fetchBlob,
  fetchProblem: () => 'Could not download.',
  TOO_LARGE_ELSEWHERE: 'Too large.',
}));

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
  sync.on = false;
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
      ['a.jpg', folder.id, 'image'],
      ['b.jpg', null, 'image'],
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
    expect(result.saved.map(({ name }) => name)).toEqual(['a 2.jpg', 'c 2.jpg']);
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
    expect(result.saved.map(({ name }) => name)).toEqual(['a 2.jpg']);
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
      ['big.webp', 'image/webp'],
      ['small.webp', 'image/webp'],
    ]);
  });

  it('ends when storage is full, since nothing more can be saved', async () => {
    const items = [await image('a.jpg'), await image('b.jpg'), await image('c.jpg')];
    store.createItem.mockImplementation(async (input) => {
      if (input.name === 'b.jpg' && input.blob)
        throw new DOMException('full', 'QuotaExceededError');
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

  it('stops at once when cancelled during a download, without waiting for it', async () => {
    sync.on = true;
    sync.fetchBlob.mockReturnValue(new Promise(() => {}));
    const elsewhere = await image('cloud.jpg');
    await db.blobs.delete(elsewhere.id);
    const controller = new AbortController();

    const running = run([elsewhere, await image('b.jpg')], { output: jpeg }, controller.signal);
    await vi.waitFor(() => expect(sync.fetchBlob).toHaveBeenCalledWith(elsewhere.id));
    controller.abort();

    const { result } = await running;
    expect(result).toMatchObject({ saved: [], failed: [], total: 2, cancelled: true });
    expect(engine.processImage).not.toHaveBeenCalled();
  });

  it('stops at once when cancelled while a picture is being measured', async () => {
    engine.probe.mockReturnValue(new Promise(() => {}));
    const controller = new AbortController();
    const running = run([await image('a.jpg')], { output: jpeg, maxSide: 100 }, controller.signal);
    await vi.waitFor(() => expect(engine.probe).toHaveBeenCalled());
    controller.abort();
    expect((await running).result).toMatchObject({ saved: [], failed: [], cancelled: true });
  });
});

describe('saveBeside', () => {
  it('puts the copy at the top when its folder was trashed meanwhile', async () => {
    const folder = await createItem({ kind: 'folder', name: 'Trip' });
    const original = await image('a.png', folder.id);
    await trashItems([folder.id]);

    const copy = await saveBeside(original, new Blob(['copy']), 'jpeg', true);

    expect(copy).toMatchObject({ name: 'a (edited).jpg', parentId: null, trashedAt: null });
    expect((await listChildren(null)).map(({ name }) => name)).toEqual(['a (edited).jpg']);
    // The original went with its folder, as it was.
    expect((await getItem(original.id))!.parentId).toBe(folder.id);
  });

  it('keeps the name of a conversion and lets the folder make it its own', async () => {
    const original = await image('a.jpg');
    expect((await saveBeside(original, new Blob(['1']), 'png', false)).name).toBe('a.png');
    expect((await saveBeside(original, new Blob(['2']), 'jpeg', false)).name).toBe('a 2.jpg');
    expect((await saveBeside(original, new Blob(['3']), 'jpeg', true)).name).toBe('a (edited).jpg');
  });
});

describe('countAnimated', () => {
  const gif = (frames: number) => {
    const header = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0, 0, 0];
    const frame = [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0];
    return new Blob([new Uint8Array([...header, ...Array(frames).fill(frame).flat(), 0x3b])]);
  };

  it('counts the pictures that move, reading only what is on this device', async () => {
    const still = await createItem({ kind: 'image', name: 'still.gif', blob: gif(1) });
    const moving = await createItem({ kind: 'image', name: 'moving.gif', blob: gif(3) });
    const elsewhere = await createItem({ kind: 'image', name: 'cloud.gif', blob: gif(3) });
    await db.blobs.delete(elsewhere.id);
    const note = await createItem({ kind: 'note', name: 'Plan', content: 'x' });

    expect(await countAnimated([still, note, elsewhere, await image('text.jpg')])).toBe(0);
    expect(await countAnimated([still, moving, elsewhere])).toBe(1);
  });
});
