// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_AREA, SAFE_AREA } from './geometry';
import { createSurface, rasterPlan, render } from './render';
import type { Edits, Job, Output, Size } from './types';

// No canvas outside a browser: these record what the renderer asks of one.
let canvases: FakeCanvas[];
let bitmaps: FakeBitmap[];
let device: {
  /** Whether a canvas of this size really gets memory. */
  holds: (size: Size) => boolean;
  encode: (canvas: FakeCanvas, type: string) => Promise<Blob>;
  /** Decoding gave nothing to see. */
  clear?: boolean;
};

type FakeBitmap = Size & { close: ReturnType<typeof vi.fn> };

class FakeCanvas {
  /** The size it was made with; `width` and `height` drop to 0 on release. */
  readonly size: Size;
  width: number;
  height: number;
  fills: unknown[][] = [];
  draws: unknown[][] = [];
  ctx = {
    fillStyle: 'black',
    imageSmoothingQuality: 'low',
    fillRect: (...args: number[]) => void this.fills.push([this.ctx.fillStyle, ...args]),
    clearRect: () => {},
    setTransform: () => {},
    drawImage: (...args: unknown[]) => void this.draws.push(args),
    getImageData: () => {
      const looked = device.clear && this.size.width === 8 && this.draws.length > 0;
      const seen = device.holds(this.size) && !looked;
      return { data: [0, 0, 0, seen ? 255 : 0] };
    },
  };

  constructor(width: number, height: number) {
    this.size = { width, height };
    this.width = width;
    this.height = height;
    canvases.push(this);
  }

  getContext = () => this.ctx;
  convertToBlob = ({ type }: { type: string }) => device.encode(this, type);
}

function bitmap(width: number, height: number): FakeBitmap {
  const made = { width, height, close: vi.fn() };
  bitmaps.push(made);
  return made;
}

let source: Size;
const createImageBitmap = vi.fn(async (input: unknown, ...args: unknown[]) => {
  if (input instanceof FakeCanvas) return bitmap(input.width, input.height);
  const { resizeWidth, resizeHeight } = (args[0] ?? {}) as ImageBitmapOptions;
  return bitmap(resizeWidth ?? source.width, resizeHeight ?? source.height);
});

const encoded = (size: number) => async (_: FakeCanvas, type: string) =>
  new Blob([new Uint8Array(size)], { type });

beforeEach(() => {
  canvases = [];
  bitmaps = [];
  source = { width: 400, height: 300 };
  device = { holds: () => true, encode: encoded(10) };
  createImageBitmap.mockClear();
  vi.stubGlobal('OffscreenCanvas', FakeCanvas);
  vi.stubGlobal('createImageBitmap', createImageBitmap);
});
afterEach(() => vi.unstubAllGlobals());

const job = (edits: Edits = {}, output: Partial<Output> = {}, more: Partial<Job> = {}): Job => ({
  blob: new Blob(['in']),
  format: 'jpeg',
  source,
  edits,
  output: { format: 'jpeg', ...output },
  ...more,
});

/** The canvases of an image, without the tiny ones that look at the browser or a decode. */
const pictures = () => canvases.filter(({ size }) => size.width * size.height > 64);

const expectAllFreed = () => {
  for (const made of bitmaps) expect(made.close).toHaveBeenCalled();
  for (const canvas of canvases) expect([canvas.width, canvas.height]).toEqual([0, 0]);
};

describe('decoding', () => {
  it('asks for the pixels upright', async () => {
    await render(job());
    expect(createImageBitmap.mock.calls[0]![1]).toEqual({ imageOrientation: 'from-image' });
  });

  it('asks for them upright when decoding reduced too', async () => {
    await render(job({ resize: { width: 40, height: 30 } }));
    expect(createImageBitmap.mock.calls[0]![1]).toEqual({
      imageOrientation: 'from-image',
      resizeWidth: 80,
      resizeHeight: 60,
      resizeQuality: 'high',
    });
  });

  /** The canvases drawn from the decoded bitmap. */
  const copies = () => pictures().filter((canvas) => canvas.draws[0]?.[0] === bitmaps[0]);

  it('takes a bitmap with nothing in it for a file that was not read', async () => {
    device.clear = true;
    await expect(render(job())).rejects.toMatchObject({ code: 'unreadable' });
    expect(pictures()).toEqual([]);
    expectAllFreed();
  });

  // `createImageBitmap(bitmap, x, y, ...)` takes the wrong part of a turned photo in Chromium.
  it('copies a crop through a canvas of its own before scaling it', async () => {
    const crop = { x: 10, y: 20, width: 100, height: 50 };
    await render(job({ crop, resize: { width: 20, height: 10 } }));
    // A small picture is cropped from its own pixels, not from a resampled copy.
    expect(createImageBitmap.mock.calls[0]![1]).toEqual({ imageOrientation: 'from-image' });
    expect(copies().map((canvas) => canvas.size)).toEqual([{ width: 100, height: 50 }]);
    expect(copies()[0]!.draws[0]!.slice(1)).toEqual([-10, -20, 400, 300]);
    expect(createImageBitmap.mock.calls[1]).toEqual([copies()[0]]);
    expect(bitmaps[0]!.close).toHaveBeenCalled();
    expectAllFreed();
  });

  it('keeps clear of the outside after a reduced decode', async () => {
    source = { width: 6000, height: 4000 };
    const crop = { x: 1001, y: 1001, width: 1000, height: 1000 };
    await render(job({ crop, resize: { width: 100, height: 100 } }));
    expect(copies()[0]!.size).toEqual({ width: 197, height: 197 });
    expect(copies()[0]!.draws[0]!.slice(1)).toEqual([-202, -202, 1200, 800]);
  });

  it('reduces a crop the device cannot copy 1:1', async () => {
    source = { width: 6000, height: 4000 };
    device.holds = ({ width, height }) => width * height <= SAFE_AREA;
    const crop = { x: 100, y: 100, width: 5800, height: 3800 };
    const result = await render(job({ crop, resize: { width: 2900, height: 1900 } }));
    expect([result.width, result.height]).toEqual([2900, 1900]);
    const [copy] = copies()
      .filter((canvas) => canvas.size.width > 5000)
      .slice(-1);
    expect(copy!.size.width * copy!.size.height).toBeLessThanOrEqual(SAFE_AREA);
    expectAllFreed();
  });

  it('frees the whole bitmap when the crop cannot be copied', async () => {
    createImageBitmap
      .mockImplementationOnce(async () => bitmap(400, 300))
      .mockImplementationOnce(async () =>
        Promise.reject(new DOMException('', 'InvalidStateError')),
      );
    const work = render(job({ crop: { x: 1, y: 1, width: 40, height: 30 } }));
    await expect(work).rejects.toMatchObject({ code: 'too-large' });
    expectAllFreed();
  });
});

describe('drawing', () => {
  const whiteFills = () =>
    pictures().flatMap((canvas) => canvas.fills.filter(([style]) => style === 'white'));

  it('puts JPEG on white', async () => {
    await render(job());
    expect(whiteFills()).toEqual([['white', 0, 0, 400, 300]]);
  });

  it.each(['png', 'webp'] as const)('keeps transparency in %s', async (format) => {
    await render(job({}, { format }));
    expect(whiteFills()).toEqual([]);
  });
});

describe('releasing', () => {
  const shrinking = { resize: { width: 40, height: 30 } };

  it('frees every bitmap and canvas after success', async () => {
    await render(job(shrinking));
    expect(bitmaps.length).toBeGreaterThan(0);
    expectAllFreed();
  });

  it('frees them when encoding fails', async () => {
    await render(job());
    device.encode = async () => Promise.reject(new DOMException('x', 'EncodingError'));
    await expect(render(job(shrinking))).rejects.toMatchObject({ code: 'too-large' });
    expectAllFreed();
  });

  it('frees the halving step when the result cannot be made', async () => {
    source = { width: 1600, height: 1200 };
    device.holds = ({ width }) => width !== 100;
    const edits = { resize: { width: 100, height: 75 } };
    const work = render(job(edits, {}, { bitmap: bitmap(1600, 1200) as unknown as ImageBitmap }));
    await expect(work).rejects.toMatchObject({ code: 'too-large' });
    expect(pictures().length).toBeGreaterThan(1);
    expectAllFreed();
  });
});

describe('aborting', () => {
  // Safari 15.0 has a signal without `throwIfAborted`.
  const oldSignal = () => ({ aborted: false }) as { aborted: boolean } & AbortSignal;
  const abortError = { name: 'AbortError' };

  it('does nothing for a signal already aborted, but frees the bitmap', async () => {
    const given = bitmap(400, 300);
    const signal = AbortSignal.abort();
    const work = render(job({}, {}, { bitmap: given as unknown as ImageBitmap }), signal);
    await expect(work).rejects.toMatchObject(abortError);
    expect([createImageBitmap.mock.calls.length, canvases.length]).toEqual([0, 0]);
    expect(given.close).toHaveBeenCalled();
  });

  it('stops after decoding, before anything is drawn', async () => {
    const signal = oldSignal();
    createImageBitmap.mockImplementationOnce(async () => {
      signal.aborted = true;
      return bitmap(400, 300);
    });
    await expect(render(job(), signal)).rejects.toMatchObject(abortError);
    expect(pictures()).toEqual([]);
    expectAllFreed();
  });

  it('stops the size search after the encode it interrupted', async () => {
    const signal = oldSignal();
    const encode = vi.fn(async (_: FakeCanvas, type: string) => {
      signal.aborted = type === 'image/jpeg' && encode.mock.lastCall![0].size.width > 1;
      return new Blob([new Uint8Array(100)], { type });
    });
    device.encode = encode;
    await expect(render(job({}, { maxBytes: 1 }), signal)).rejects.toMatchObject(abortError);
    expect(encode.mock.calls.filter(([canvas]) => canvas.size.width > 1)).toHaveLength(1);
    expectAllFreed();
  });
});

describe('limits', () => {
  const onlySafe = ({ width, height }: Size) => width * height <= SAFE_AREA;

  it('never makes a canvas over the largest area', () => {
    expect(() => createSurface({ width: 8193, height: 8192 })).toThrow(
      'Image too large for this device',
    );
    expect(canvases).toEqual([]);
  });

  it('refuses a canvas that reads back empty', () => {
    device.holds = () => false;
    expect(() => createSurface({ width: 100, height: 100 })).toThrow(
      'Image too large for this device',
    );
    expectAllFreed();
  });

  it.each([
    [5712, 4284],
    [8064, 6048],
    [8160, 6120],
    [9248, 6936],
  ])('shrinks %ix%i to what an older phone holds', async (width, height) => {
    source = { width, height };
    device.holds = onlySafe;
    await expect(render(job())).rejects.toMatchObject({ code: 'too-large' });
    const result = await render(job({}, { maxBytes: 1e6 }));
    expect(result.scaled).toBe(true);
    expect(result.width * result.height).toBeLessThanOrEqual(SAFE_AREA);
    expect(result.width * result.height).toBeGreaterThan(SAFE_AREA * 0.999);
  });

  it('rounds down at the largest area too', async () => {
    source = { width: 8201, height: 9003 };
    const result = await render(job({}, { maxBytes: 1e6 }, { format: 'png' }));
    expect(result.width * result.height).toBeLessThanOrEqual(MAX_AREA);
  });

  it.each([
    ['webp', 16383],
    ['jpeg', 65500],
    ['avif', 32768],
  ] as const)('names the side limit of %s as a limit of the format', async (format, side) => {
    const edits = { resize: { width: side + 1, height: 4 } };
    await expect(render(job(edits, { format }))).rejects.toMatchObject({
      code: 'format-limit',
      message: 'Image too large for this format',
    });
    expect(canvases).toEqual([]);
  });

  it('shrinks to the side limit for a size target', async () => {
    const edits = { resize: { width: 20000, height: 100 } };
    const result = await render(job(edits, { format: 'webp', maxBytes: 1e6 }));
    expect([result.width, result.height, result.scaled]).toEqual([16383, 82, true]);
  });
});

describe('rasterPlan', () => {
  const onlySafe = ({ width, height }: Size) => width * height <= SAFE_AREA;

  it('draws only a crop of a large vector image', () => {
    device.holds = onlySafe;
    source = { width: 6000, height: 4000 };
    const crop = { x: 100, y: 200, width: 800, height: 600 };
    expect(rasterPlan(job({ crop }, {}, { format: 'svg' }))).toEqual({
      region: crop,
      size: { width: 800, height: 600 },
    });
  });

  it('draws no larger than the device holds', () => {
    device.holds = onlySafe;
    source = { width: 8064, height: 6048 };
    const { size } = rasterPlan(job({}, { maxBytes: 1e6 }));
    expect(size.width * size.height).toBeLessThanOrEqual(SAFE_AREA);
    // The one canvas tried beyond that is the probe for the full result.
    expect(canvases.filter((canvas) => !onlySafe(canvas.size))).toHaveLength(1);
  });

  it('draws small for a small result', () => {
    source = { width: 8000, height: 6000 };
    expect(rasterPlan(job({ resize: { width: 80, height: 60 } })).size).toEqual({
      width: 160,
      height: 120,
    });
  });

  it('refuses before drawing what could not be saved', () => {
    const edits = { resize: { width: 20000, height: 4 } };
    expect(() => rasterPlan(job(edits, { format: 'webp' }))).toThrow('for this format');
  });
});
