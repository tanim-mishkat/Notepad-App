import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// jsdom has no canvas: this one is as wide as its text is long.
const context = {
  font: '',
  fillStyle: '',
  direction: '',
  textAlign: '',
  up: 8,
  down: 2,
  setTransform: vi.fn(),
  fillRect: vi.fn(),
  fillText: vi.fn(),
  measureText(text: string) {
    return {
      width: text.length * 10,
      actualBoundingBoxAscent: this.up,
      actualBoundingBoxDescent: this.down,
    };
  },
};
const load = vi.fn(async () => ({}));
const add = vi.fn();

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  Object.assign(context, { up: 8, down: 2 });
  vi.stubGlobal(
    'FontFace',
    class {
      load = load;
    },
  );
  Object.defineProperty(document, 'fonts', { value: { add }, configurable: true });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AA');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const drawer = async () => (await import('./lineRender')).createLineDrawer();

describe('line drawer', () => {
  it('makes one image per line, as wide as its block', async () => {
    const draw = await drawer();
    const images = draw({ text: 'one two three', width: 70, size: 10 });
    expect(images).toEqual(
      Array(2).fill({ image: 'data:image/png;base64,AA', width: 70, height: 14 }),
    );
    expect(context.fillText.mock.calls.map(([text]) => text)).toEqual(['one two', 'three']);
    expect(context.font).toBe('10px NoteRoboto, system-ui, sans-serif');
  });

  it('draws right-to-left lines from the right, and bold and code in their fonts', async () => {
    const draw = await drawer();
    draw({ text: 'שלום', width: 100, size: 10, bold: true });
    expect([context.direction, context.textAlign]).toEqual(['rtl', 'right']);
    expect(context.fillText).toHaveBeenLastCalledWith('שלום', 100, expect.any(Number));
    expect(context.font).toMatch(/^bold 10px/);
    draw({ text: 'x', width: 100, size: 9, code: true });
    expect([context.direction, context.fillStyle]).toEqual(['ltr', 'black']);
    expect(context.font).toBe('9px "Courier New", monospace');
  });

  it('grows a line for marks that reach past it', async () => {
    const draw = await drawer();
    Object.assign(context, { up: 20, down: 10 });
    expect(draw({ text: 'a', width: 100, size: 10 })[0].height).toBe(30);
    expect(context.fillText).toHaveBeenLastCalledWith('a', 0, 20);
  });

  it('loads the font once', async () => {
    await drawer();
    await (await import('./lineRender')).createLineDrawer();
    expect(load).toHaveBeenCalledTimes(2);
    expect(add).toHaveBeenCalledTimes(2);
  });

  it('draws without the font when it fails to load, and tries again', async () => {
    load.mockRejectedValueOnce(new Error('no font'));
    const { createLineDrawer } = await import('./lineRender');
    const draw = await createLineDrawer();
    expect(draw({ text: 'a', width: 100, size: 10 })).toHaveLength(1);
    load.mockClear();
    await createLineDrawer();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('says so when there is no canvas', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    await expect(drawer()).rejects.toThrow('cannot draw');
  });
});
