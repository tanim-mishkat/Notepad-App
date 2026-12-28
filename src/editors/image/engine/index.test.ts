import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ImageError, probe, processImage, supportedOutputs } from './index';
import type { Job, Result } from './types';

// jsdom has no canvas: the renderer and the <img> work are faked.
const fake = vi.hoisted(() => ({
  render: vi.fn(),
  load: vi.fn(),
  rasterize: vi.fn(),
  close: vi.fn(),
  orients: vi.fn(),
}));
vi.mock('./render', () => ({ render: fake.render, encodesNatively: async () => false }));
vi.mock('./element', () => ({ load: fake.load, bitmapsOrient: fake.orients }));

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const png = () => new File([PNG], 'really-a-png.jpg', { type: 'image/jpeg' });
const RESULT: Result = { blob: new Blob(['out']), width: 4, height: 3, scaled: false };
const jpeg = { format: 'jpeg' } as const;

beforeEach(() => {
  vi.clearAllMocks();
  fake.orients.mockResolvedValue(true);
  fake.load.mockResolvedValue({
    size: { width: 40, height: 30 },
    rasterize: fake.rasterize,
    close: fake.close,
  });
  fake.rasterize.mockResolvedValue({ close: vi.fn() });
  fake.render.mockResolvedValue(RESULT);
});

const abortError = { name: 'AbortError' };
const never = () => new Promise<never>(() => {});

describe('processImage without a worker', () => {
  it('goes by the content, not the name or the type', async () => {
    expect(await processImage(png(), {}, jpeg)).toBe(RESULT);
    const job = fake.render.mock.calls[0]![0] as Job;
    expect([job.format, job.blob.type, job.source]).toEqual([
      'png',
      'image/png',
      { width: 40, height: 30 },
    ]);
    expect(fake.close).toHaveBeenCalled();
  });

  it('decodes through <img> where bitmaps ignore orientation', async () => {
    fake.orients.mockResolvedValue(false);
    await processImage(png(), {}, jpeg);
    expect((fake.render.mock.calls[0]![0] as Job).bitmap).toBeDefined();
  });

  it('tries <img> when the bitmap decoder refuses the file', async () => {
    fake.render.mockRejectedValueOnce(new ImageError('unreadable'));
    expect(await processImage(png(), {}, jpeg)).toBe(RESULT);
    expect(fake.rasterize).toHaveBeenCalledTimes(1);
    expect(fake.render).toHaveBeenCalledTimes(2);
  });

  it('does not try twice for anything else', async () => {
    fake.render.mockRejectedValue(new ImageError('too-large'));
    await expect(processImage(png(), {}, jpeg)).rejects.toThrow('Image too large for this device');
    expect(fake.render).toHaveBeenCalledTimes(1);
  });

  it('never shows the text of a browser error', async () => {
    fake.render.mockRejectedValue(new DOMException('The source width is 0.', 'IndexSizeError'));
    await expect(processImage(png(), {}, jpeg)).rejects.toThrow('Could not read this image');
  });

  it.each([
    ['an empty file', new Blob([]), {}, jpeg, 'Could not read this image'],
    ['text', new Blob(['hello']), {}, jpeg, 'Could not read this image'],
    ['a bad size', png(), { resize: { width: 0, height: 1 } }, jpeg, 'Invalid image size'],
    ['a bad target', png(), {}, { ...jpeg, maxBytes: 0 }, 'Invalid image size'],
  ])('rejects %s', async (_, blob, edits, output, message) => {
    await expect(processImage(blob, edits, output)).rejects.toThrow(message);
    expect(fake.render).not.toHaveBeenCalled();
  });

  it('rejects at once when already aborted', async () => {
    const signal = AbortSignal.abort();
    await expect(processImage(png(), {}, jpeg, signal)).rejects.toMatchObject(abortError);
    expect(fake.load).not.toHaveBeenCalled();
  });

  it('rejects promptly when aborted while rendering', async () => {
    const controller = new AbortController();
    fake.render.mockImplementation(never);
    const work = processImage(png(), {}, jpeg, controller.signal);
    await vi.waitFor(() => expect(fake.render).toHaveBeenCalled());
    controller.abort();
    await expect(work).rejects.toMatchObject(abortError);
  });

  it('releases a bitmap decoded for an aborted job', async () => {
    const controller = new AbortController();
    const bitmap = { close: vi.fn() };
    fake.orients.mockResolvedValue(false);
    fake.rasterize.mockImplementation(async () => {
      controller.abort();
      return bitmap;
    });
    await expect(processImage(png(), {}, jpeg, controller.signal)).rejects.toMatchObject(
      abortError,
    );
    await vi.waitFor(() => expect(bitmap.close).toHaveBeenCalled());
    expect(fake.render).not.toHaveBeenCalled();
  });
});

describe('processImage with a worker', () => {
  class FakeWorker {
    static last: FakeWorker;
    onmessage?: (event: { data: unknown }) => void;
    onerror?: (event: { preventDefault: () => void }) => void;
    postMessage = vi.fn();
    terminate = vi.fn();
    constructor() {
      FakeWorker.last = this;
      FakeWorker.made++;
    }
    static made = 0;
    say = (data: unknown) => this.onmessage!({ data });
    fail = () => this.onerror!({ preventDefault: () => {} });
  }

  beforeEach(() => {
    FakeWorker.made = 0;
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('OffscreenCanvas', class {});
  });
  afterEach(() => vi.unstubAllGlobals());

  const started = async (signal?: AbortSignal) => {
    const made = FakeWorker.made;
    const work = processImage(png(), {}, jpeg, signal);
    await vi.waitFor(() => expect(FakeWorker.made).toBe(made + 1));
    return { work, worker: FakeWorker.last };
  };

  it('sends the job once the worker is up, and ends it afterwards', async () => {
    const { work, worker } = await started();
    expect(worker.postMessage).not.toHaveBeenCalled();
    worker.say('ready');
    expect(worker.postMessage).toHaveBeenCalledTimes(1);
    worker.say({ result: RESULT });
    expect(await work).toBe(RESULT);
    expect(worker.terminate).toHaveBeenCalled();
    expect(fake.render).not.toHaveBeenCalled();
  });

  it('ends the worker on abort', async () => {
    const controller = new AbortController();
    const { work, worker } = await started(controller.signal);
    worker.say('ready');
    controller.abort();
    await expect(work).rejects.toMatchObject(abortError);
    await vi.waitFor(() => expect(worker.terminate).toHaveBeenCalled());
  });

  it('works on this thread when the worker cannot start', async () => {
    const { work, worker } = await started();
    worker.fail();
    expect(await work).toBe(RESULT);
    expect(fake.render).toHaveBeenCalledTimes(1);
  });

  it('does not repeat on this thread a job that killed the worker', async () => {
    const { work, worker } = await started();
    worker.say('ready');
    worker.fail();
    await expect(work).rejects.toThrow('Image too large for this device');
    expect(fake.render).not.toHaveBeenCalled();
  });

  it('brings an error of the worker back as the same type', async () => {
    const { work, worker } = await started();
    worker.say('ready');
    worker.say({ error: 'unsupported' });
    await expect(work).rejects.toBeInstanceOf(ImageError);
    await expect(work).rejects.toMatchObject({ code: 'unsupported' });
  });
});

describe('probe and supportedOutputs', () => {
  it('reports the size, format and animation', async () => {
    expect(await probe(png())).toEqual({ width: 40, height: 30, format: 'png', animated: false });
  });

  it('offers the WebAssembly formats only where it runs', async () => {
    expect(await supportedOutputs()).toEqual(['jpeg', 'png', 'webp', 'avif']);
    vi.stubGlobal('WebAssembly', undefined);
    expect(await supportedOutputs()).toEqual(['jpeg', 'png']);
    await expect(processImage(png(), {}, { format: 'avif' })).rejects.toThrow(
      'Image format not supported on this device',
    );
    vi.unstubAllGlobals();
  });
});
