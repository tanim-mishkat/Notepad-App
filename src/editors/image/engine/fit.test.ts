// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fit, MAX_ENCODES, MIN_LONG_SIDE, MIN_QUALITY, SHRINK } from './fit';

/** A file whose size follows the quality and the area. PNG counts as full quality. */
function codec(bytes: number) {
  const calls: { q: number | undefined; scale: number }[] = [];
  const encode = async (q: number | undefined, scale: number) => {
    calls.push({ q, scale });
    return new Blob([new Uint8Array(Math.ceil(bytes * (q ?? 1) * scale * scale))]);
  };
  const scales = () => [...new Set(calls.map((call) => call.scale))];
  const atEach = () => scales().map((scale) => calls.filter((c) => c.scale === scale).length);
  return { calls, encode, scales, atEach };
}

const longSide = 4000;

describe('fit', () => {
  it('encodes once without a target', async () => {
    const { calls, encode } = codec(1000);
    const result = await fit(encode, { quality: 0.82, longSide });
    expect([result.quality, result.scale, calls.length]).toEqual([0.82, 1, 1]);
  });

  it('keeps the requested quality when that fits', async () => {
    const { calls, encode } = codec(1000);
    const result = await fit(encode, { maxBytes: 900, quality: 0.82, longSide });
    expect([result.quality, result.scale, calls.length]).toEqual([0.82, 1, 1]);
  });

  it('lowers the quality to the highest that fits', async () => {
    const { calls, encode } = codec(10_000);
    const result = await fit(encode, { maxBytes: 6000, quality: 0.82, longSide });
    expect(result.scale).toBe(1);
    expect(result.blob.size).toBeLessThanOrEqual(6000);
    expect(result.quality).toBeGreaterThan(0.57);
    expect(result.quality).toBeLessThanOrEqual(0.6);
    expect(calls.length).toBeLessThanOrEqual(MAX_ENCODES);
  });

  it('shrinks when the lowest quality is still too large', async () => {
    const { encode, scales, atEach } = codec(100_000);
    const result = await fit(encode, { maxBytes: 20_000, quality: 0.82, longSide });
    expect(result.blob.size).toBeLessThanOrEqual(20_000);
    expect(result.scale).toBeLessThan(1);
    expect(result.quality).toBeGreaterThanOrEqual(MIN_QUALITY);
    // The largest step at which the floor fits.
    expect(MIN_QUALITY * 100_000 * (result.scale / SHRINK) ** 2).toBeGreaterThan(20_000);
    expect(scales()[1]).toBeCloseTo(SHRINK);
    const counts = atEach();
    expect(Math.max(...counts)).toBeLessThanOrEqual(MAX_ENCODES);
    // One encode is enough to reject a size in between.
    expect(counts.slice(1, -1).every((count) => count === 1)).toBe(true);
  });

  it('takes the requested quality at a smaller size if it fits there', async () => {
    const encode = async (_: number | undefined, scale: number) =>
      new Blob([new Uint8Array(scale === 1 ? 1000 : 10)]);
    const result = await fit(encode, { maxBytes: 100, quality: 0.82, longSide });
    expect([result.quality, result.scale]).toEqual([0.82, SHRINK]);
  });

  it('returns the smallest result when nothing fits', async () => {
    const { calls, encode, scales } = codec(1e9);
    const result = await fit(encode, { maxBytes: 10, quality: 0.82, longSide: 640 });
    expect(result.scale).toBeCloseTo(MIN_LONG_SIDE / 640);
    expect(result.quality).toBe(MIN_QUALITY);
    expect(result.blob.size).toBeGreaterThan(10);
    expect(calls.length).toBe(scales().length + 1);
  });

  it('never enlarges a picture already under the floor', async () => {
    const { encode, scales } = codec(1000);
    const result = await fit(encode, { maxBytes: 1, quality: 0.82, longSide: 20 });
    expect([result.scale, scales()]).toEqual([1, [1]]);
  });

  it('only shrinks a lossless format', async () => {
    const { calls, encode, atEach } = codec(100_000);
    const result = await fit(encode, { maxBytes: 30_000, longSide });
    expect(result.blob.size).toBeLessThanOrEqual(30_000);
    expect(result.quality).toBeUndefined();
    expect(calls.every((call) => call.q === undefined)).toBe(true);
    expect(atEach().every((count) => count === 1)).toBe(true);
  });

  it('keeps a quality below the floor as asked', async () => {
    const { calls, encode } = codec(100_000);
    await fit(encode, { maxBytes: 5000, quality: 0.2, longSide });
    expect(calls.every((call) => call.q === 0.2)).toBe(true);
  });

  it('starts at the scale it is given', async () => {
    const { calls, encode } = codec(1000);
    await fit(encode, { maxBytes: 900, quality: 0.82, longSide, startScale: 0.5 });
    expect(calls).toEqual([{ q: 0.82, scale: 0.5 }]);
  });

  it('stays within the budget whatever the sizes', async () => {
    for (let maxBytes = 1; maxBytes < 3e6; maxBytes *= 1.7) {
      const { encode, atEach } = codec(2e6);
      await fit(encode, { maxBytes, quality: 1, longSide });
      expect(Math.max(...atEach())).toBeLessThanOrEqual(MAX_ENCODES);
    }
  });
});
