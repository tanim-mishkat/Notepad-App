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
  plan: vi.fn(),
}));
vi.mock('./render', () => ({
  render: fake.render,
  rasterPlan: fake.plan,
  encodesNatively: async () => false,
}));
vi.mock('./element', () => ({ load: fake.load, bitmapsOrient: fake.orients }));

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const png = () => new File([PNG], 'really-a-png.jpg', { type: 'image/jpeg' });
const RESULT: Result = { blob: new Blob(['out']), width: 4, height: 3, scaled: false };
const jpeg = { format: 'jpeg' } as const;
const PLAN = { region: { x: 0, y: 0, width: 40, height: 30 }, size: { width: 20, height: 15 } };

beforeEach(() => {
  vi.clearAllMocks();
  fake.orients.mockResolvedValue(true);
  fake.load.mockResolvedValue({
    size: { width: 40, height: 30 },
    rasterize: fake.rasterize,
    close: fake.close,
  });
  fake.plan.mockReturnValue(PLAN);
  fake.rasterize.mockResolvedValue({ close: vi.fn() });
  fake.render.mockResolvedValue(RESULT);
});

const abortError = { name: 'AbortError' };
/** Like the real renderer, ends when its signal aborts and not before. */
const untilAborted = (_: Job, signal: AbortSignal) =>
  new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(new DOMException('', 'AbortError')));
  });

function deferred() {
  let resolve!: (result: Result) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<Result>((...settle) => ([resolve, reject] = settle));
  return { promise, resolve, reject };
}

/** The start of a JPEG coded as the frame marker `0xc0 + frame` says, after `padding`. */
const jpegStart = (frame: number, padding = 0) => {
  const comment = [0xff, 0xfe, (padding + 2) >> 8, (padding + 2) & 255, ...Array(padding).fill(32)];
  const header = [0xff, 0xc0 + frame, 0, 11, 8, 0, 8, 0, 8, 1, 1, 0x11, 0];
  return new Blob([new Uint8Array([0xff, 0xd8, ...(padding ? comment : []), ...header])]);
};

describe('a JPEG coded as few decoders read it', () => {
  it.each([3, 5, 9, 11])('of frame type %d is refused before anything loads it', async (frame) => {
    const refused = { code: 'unreadable', message: 'Could not read this image' };
    await expect(probe(jpegStart(frame))).rejects.toMatchObject(refused);
    await expect(processImage(jpegStart(frame), {}, jpeg)).rejects.toMatchObject(refused);
    expect(fake.load).not.toHaveBeenCalled();
  });

  it.each([0, 1, 2])('is not one of frame type %d', async (frame) => {
    await expect(probe(jpegStart(frame))).resolves.toMatchObject({ format: 'jpeg' });
  });

  it('is found behind more metadata than identifying a file reads', async () => {
    await expect(probe(jpegStart(9, 65_533))).rejects.toMatchObject({ code: 'unreadable' });
  });
});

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

  // Handing the input back would keep its metadata.
  it('re-encodes even with no edits and the same format', async () => {
    const input = png();
    expect(await processImage(input, {}, { format: 'png' })).toBe(RESULT);
    expect(fake.render).toHaveBeenCalledTimes(1);
    expect((fake.render.mock.calls[0]![0] as Job).output.format).toBe('png');
  });

  it('decodes through <img> where bitmaps ignore orientation, at the planned size', async () => {
    fake.orients.mockResolvedValue(false);
    await processImage(png(), {}, jpeg);
    expect((fake.render.mock.calls[0]![0] as Job).bitmap).toBeDefined();
    expect(fake.rasterize).toHaveBeenCalledWith(PLAN.region, PLAN.size);
  });

  it('draws nothing when the plan refuses the job', async () => {
    fake.orients.mockResolvedValue(false);
    fake.plan.mockImplementation(() => {
      throw new ImageError('format-limit');
    });
    await expect(processImage(png(), {}, jpeg)).rejects.toThrow('Image too large for this format');
    expect(fake.rasterize).not.toHaveBeenCalled();
    expect(fake.close).toHaveBeenCalled();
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
    fake.render.mockImplementation(untilAborted);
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

describe('one job at a time', () => {
  it('starts the next only when the last is done, in order', async () => {
    const first = deferred();
    fake.render.mockReturnValueOnce(first.promise);
    const one = processImage(png(), {}, jpeg);
    const two = processImage(png(), {}, { format: 'png' });
    await vi.waitFor(() => expect(fake.render).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect([fake.load.mock.calls.length, fake.render.mock.calls.length]).toEqual([1, 1]);
    first.resolve(RESULT);
    await Promise.all([one, two]);
    expect((fake.render.mock.calls[1]![0] as Job).output.format).toBe('png');
  });

  it('drops an aborted job from the queue at once', async () => {
    const first = deferred();
    fake.render.mockReturnValueOnce(first.promise);
    const one = processImage(png(), {}, jpeg);
    const controller = new AbortController();
    const two = processImage(png(), {}, jpeg, controller.signal);
    controller.abort();
    // Rejected while the first is still running.
    await expect(two).rejects.toMatchObject(abortError);
    first.resolve(RESULT);
    await one;
    await processImage(png(), {}, jpeg);
    expect(fake.load).toHaveBeenCalledTimes(2);
  });

  it('goes on after the running job is aborted', async () => {
    const controller = new AbortController();
    fake.render.mockImplementationOnce(untilAborted);
    const one = processImage(png(), {}, jpeg, controller.signal);
    const two = processImage(png(), {}, jpeg);
    await vi.waitFor(() => expect(fake.render).toHaveBeenCalledTimes(1));
    controller.abort();
    await expect(one).rejects.toMatchObject(abortError);
    expect(await two).toBe(RESULT);
  });

  it('goes on after the running job fails', async () => {
    fake.render.mockRejectedValueOnce(new ImageError('too-large'));
    const one = processImage(png(), {}, jpeg);
    const two = processImage(png(), {}, jpeg);
    await expect(one).rejects.toThrow('too large');
    expect(await two).toBe(RESULT);
  });
});

describe('processImage with a worker', () => {
  class FakeWorker {
    static last: FakeWorker;
    onmessage?: (event: { data: unknown }) => void;
    onmessageerror?: () => void;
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
  const ready = { lock: null };

  it('sends the job once the worker is up, and ends it afterwards', async () => {
    const { work, worker } = await started();
    expect(worker.postMessage).not.toHaveBeenCalled();
    worker.say(ready);
    expect(worker.postMessage).toHaveBeenCalledTimes(1);
    worker.say({ result: RESULT });
    expect(await work).toBe(RESULT);
    expect(worker.terminate).toHaveBeenCalled();
    expect(fake.render).not.toHaveBeenCalled();
  });

  it('ends the worker on abort', async () => {
    const controller = new AbortController();
    const { work, worker } = await started(controller.signal);
    worker.say(ready);
    controller.abort();
    await expect(work).rejects.toMatchObject(abortError);
    await vi.waitFor(() => expect(worker.terminate).toHaveBeenCalled());
  });

  it('closes a bitmap decoded here when aborted before the worker is ready', async () => {
    const bitmap = { close: vi.fn() };
    fake.orients.mockResolvedValue(false);
    fake.rasterize.mockResolvedValue(bitmap);
    const controller = new AbortController();
    const { work, worker } = await started(controller.signal);
    controller.abort();
    await expect(work).rejects.toMatchObject(abortError);
    await vi.waitFor(() => expect(bitmap.close).toHaveBeenCalled());
    expect(worker.postMessage).not.toHaveBeenCalled();
    expect(worker.terminate).toHaveBeenCalled();
  });

  it('works on this thread when the worker cannot start', async () => {
    const { work, worker } = await started();
    worker.fail();
    expect(await work).toBe(RESULT);
    expect(fake.render).toHaveBeenCalledTimes(1);
  });

  it('gives up on a worker that never says it is ready', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { work, worker } = await started();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await work).toBe(RESULT);
      expect(worker.terminate).toHaveBeenCalled();
      expect(fake.render).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('works on this thread when the job cannot be sent', async () => {
    const { work, worker } = await started();
    worker.postMessage.mockImplementation(() => {
      throw new DOMException('no', 'DataCloneError');
    });
    worker.say(ready);
    expect(await work).toBe(RESULT);
    expect(fake.render).toHaveBeenCalledTimes(1);
  });

  it('settles when a reply cannot be read', async () => {
    const { work, worker } = await started();
    worker.say(ready);
    worker.onmessageerror!();
    await expect(work).rejects.toThrow('Image too large for this device');
  });

  describe('where there are locks', () => {
    let gone: () => void;
    let signal: AbortSignal;
    const request = vi.fn(
      async (_: string, options: { signal: AbortSignal }, granted: () => void) => {
        gone = granted;
        signal = options.signal;
      },
    );
    beforeEach(() => {
      Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } });
    });
    afterEach(() => {
      Reflect.deleteProperty(navigator, 'locks');
    });

    it('settles when the worker goes without a word', async () => {
      const { work, worker } = await started();
      worker.say({ lock: 'image-worker-1' });
      expect(request.mock.lastCall![0]).toBe('image-worker-1');
      gone();
      await expect(work).rejects.toThrow('Image too large for this device');
    });

    it('stops waiting for the lock once the result is in', async () => {
      const { work, worker } = await started();
      worker.say({ lock: 'image-worker-2' });
      expect(signal.aborted).toBe(false);
      worker.say({ result: RESULT });
      await work;
      await vi.waitFor(() => expect(signal.aborted).toBe(true));
    });
  });

  it('does not repeat on this thread a job that killed the worker', async () => {
    const { work, worker } = await started();
    worker.say(ready);
    worker.fail();
    await expect(work).rejects.toThrow('Image too large for this device');
    expect(fake.render).not.toHaveBeenCalled();
  });

  it('brings an error of the worker back as the same type', async () => {
    const { work, worker } = await started();
    worker.say(ready);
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
