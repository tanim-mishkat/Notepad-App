import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bitmapsOrient, load } from './element';

// jsdom loads no pictures and has no canvas.
const fake = vi.hoisted(() => ({
  surface: { ctx: { drawImage: vi.fn() }, canvas: {} },
  createSurface: vi.fn(),
  release: vi.fn(),
}));
vi.mock('./render', () => ({ createSurface: fake.createSurface, release: fake.release }));

let loads: boolean;
const decode = vi.fn<() => Promise<void>>();
const sources: string[] = [];

class FakeImage {
  naturalWidth = 400;
  naturalHeight = 300;
  onload?: () => void;
  onerror?: () => void;
  decode = decode;
  set src(url: string) {
    sources.push(url);
    queueMicrotask(() => (loads ? this.onload!() : this.onerror!()));
  }
}

const revoke = vi.fn();
const createImageBitmap = vi.fn<(...args: unknown[]) => Promise<{ close: () => void }>>();

beforeEach(() => {
  vi.clearAllMocks();
  createImageBitmap.mockResolvedValue({ close: vi.fn() });
  decode.mockResolvedValue();
  loads = true;
  sources.length = 0;
  fake.createSurface.mockReturnValue(fake.surface);
  URL.createObjectURL = () => 'blob:one';
  URL.revokeObjectURL = revoke;
  vi.stubGlobal('Image', FakeImage);
  vi.stubGlobal('createImageBitmap', createImageBitmap);
  vi.stubGlobal('ImageData', class {});
});
afterEach(() => vi.unstubAllGlobals());

describe('load', () => {
  it('reads the size and lets go of the file when closed', async () => {
    const loaded = await load(new Blob(['x']), 'jpeg');
    expect(loaded.size).toEqual({ width: 400, height: 300 });
    expect(revoke).not.toHaveBeenCalled();
    loaded.close();
    expect(revoke).toHaveBeenCalledWith('blob:one');
  });

  it('draws only the region, at the size asked for', async () => {
    const loaded = await load(new Blob(['x']), 'jpeg');
    const region = { x: 100, y: 50, width: 200, height: 100 };
    await loaded.rasterize(region, { width: 100, height: 50 });
    expect(fake.createSurface).toHaveBeenCalledWith({ width: 100, height: 50 });
    const [, ...placed] = fake.surface.ctx.drawImage.mock.calls[0]!;
    expect(placed).toEqual([-50, -25, 200, 150]);
    expect(fake.release).toHaveBeenCalledWith(fake.surface);
  });

  it('releases the canvas when the bitmap cannot be made', async () => {
    createImageBitmap.mockRejectedValueOnce(new Error('no'));
    const loaded = await load(new Blob(['x']), 'jpeg');
    const region = { x: 0, y: 0, width: 4, height: 4 };
    await expect(loaded.rasterize(region, region)).rejects.toThrow();
    expect(fake.release).toHaveBeenCalled();
  });

  it('draws only once the pixels are decoded, which reading the size does not wait for', async () => {
    let decoded!: () => void;
    decode.mockReturnValue(new Promise((resolve) => (decoded = resolve)));
    const loaded = await load(new Blob(['x']), 'jpeg');
    expect(decode).not.toHaveBeenCalled();
    const region = { x: 0, y: 0, width: 4, height: 4 };
    const drawn = loaded.rasterize(region, region);
    await Promise.resolve();
    expect(fake.surface.ctx.drawImage).not.toHaveBeenCalled();
    decoded();
    await drawn;
    expect(fake.surface.ctx.drawImage).toHaveBeenCalled();
  });

  it('rejects rather than draw what does not decode', async () => {
    decode.mockRejectedValue(new DOMException('', 'EncodingError'));
    const loaded = await load(new Blob(['x']), 'jpeg');
    const region = { x: 0, y: 0, width: 4, height: 4 };
    await expect(loaded.rasterize(region, region)).rejects.toThrow('Could not read this image');
    expect(fake.createSurface).not.toHaveBeenCalled();
  });

  it.each([
    ['jpeg', 'Could not read this image'],
    ['heic', 'Image format not supported on this device'],
    ['avif', 'Image format not supported on this device'],
  ] as const)('says why a %s does not load', async (format, message) => {
    loads = false;
    await expect(load(new Blob(['x']), format)).rejects.toThrow(message);
    expect(revoke).toHaveBeenCalled();
  });

  it('takes the size of an SVG from its root and draws it from a data URL', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"/>';
    const loaded = await load(new Blob([svg]), 'svg');
    expect(loaded.size).toEqual({ width: 1024, height: 512 });
    expect(decodeURIComponent(sources[0]!)).toContain('width="1024" height="512"');
    expect(sources[0]).toMatch(/^data:image\/svg\+xml/);
  });

  it('rejects what only looks like an SVG', async () => {
    await expect(load(new Blob(['<svg><open>']), 'svg')).rejects.toThrow(
      'Could not read this image',
    );
  });
});

describe('bitmapsOrient', () => {
  it('asks the browser for upright pixels', async () => {
    expect(await bitmapsOrient()).toBe(true);
    expect(createImageBitmap.mock.calls[0]![1]).toEqual({ imageOrientation: 'from-image' });
  });
});
