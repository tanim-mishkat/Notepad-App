// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { isAnimated, sniff } from './sniff';

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(
    parts.flatMap((part) =>
      typeof part === 'string' ? [...part].map((c) => c.charCodeAt(0)) : part,
    ),
  );
const ftyp = (...brands: string[]) =>
  bytes(
    [0, 0, 0, 16 + 4 * (brands.length - 1)],
    'ftyp',
    brands[0],
    [0, 0, 0, 0],
    ...brands.slice(1),
  );
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const chunk = (type: string, length = 0) =>
  bytes([0, 0, 0, length], type, new Array<number>(length + 4).fill(0));

const SAMPLES = {
  jpeg: bytes([0xff, 0xd8, 0xff, 0xe0]),
  png: bytes(PNG),
  gif: bytes('GIF89a'),
  webp: bytes('RIFF', [1, 0, 0, 0], 'WEBPVP8 '),
  bmp: bytes('BM', new Array<number>(12).fill(0), [40, 0, 0, 0]),
  avif: ftyp('avif', 'mif1', 'miaf'),
  heic: ftyp('heic', 'mif1'),
  svg: bytes('<svg xmlns="http://www.w3.org/2000/svg"/>'),
};

describe('sniff', () => {
  it.each(Object.entries(SAMPLES))('knows %s', (format, sample) => {
    expect(sniff(sample)).toBe(format);
  });

  it.each(Object.entries(SAMPLES))('refuses a %s cut short', (format, sample) => {
    // Just past the shortest signature that could still be told apart.
    if (format !== 'svg') expect(sniff(sample.slice(0, 2))).toBeNull();
    expect(sniff(sample.slice(0, 0))).toBeNull();
  });

  it('reads the brands of AVIF files that lead with a generic one', () => {
    expect(sniff(ftyp('mif1', 'avif'))).toBe('avif');
    expect(sniff(ftyp('mif1'))).toBe('heic');
    expect(sniff(ftyp('isom', 'mp42'))).toBeNull();
  });

  it('finds an SVG behind a BOM, a declaration, comments and a doctype', () => {
    const svg =
      '\ufeff<?xml version="1.0"?>\n<!-- a -->\n<!-- b -->\n<!DOCTYPE svg [<!ENTITY x "y">]>\n<svg>';
    expect(sniff(new TextEncoder().encode(svg))).toBe('svg');
    expect(sniff(bytes('<s:svg xmlns:s="x">'))).toBe('svg');
    const utf16 = [0xff, 0xfe, ...[...'<svg>'].flatMap((c) => [c.charCodeAt(0), 0])];
    expect(sniff(bytes(utf16))).toBe('svg');
  });

  it.each([
    ['a ] inside an entity', '<!DOCTYPE svg [<!ENTITY a "x]y">]>'],
    ['brackets inside a comment', '<!DOCTYPE svg [<!-- it\'s [a] > --> <!ENTITY a "b">]>'],
    ['a > inside an identifier', '<!DOCTYPE svg SYSTEM "a>b.dtd">'],
    ['a > and [ in a comment', '<!-- a > [ -->\n<?pi ] > ?>'],
    ['a long comment', `<!--${'- ] > '.repeat(8000)}-->`],
  ])('finds an SVG after %s', (_, prolog) => {
    expect(sniff(new TextEncoder().encode(`${prolog}<svg>`))).toBe('svg');
  });

  it('gives up quickly on a prolog that never ends', () => {
    for (const piece of ['[', '<!DOCTYPE [', '<!DOCTYPE "', '<!-- -', '<? ?', '<!DOCTYPE a ']) {
      expect(sniff(bytes('<!DOCTYPE [', piece.repeat(65536 / piece.length)))).toBeNull();
      expect(sniff(bytes(piece.repeat(65536 / piece.length)))).toBeNull();
    }
  });

  it('takes nothing else for an SVG', () => {
    expect(sniff(bytes('<html><svg></svg></html>'))).toBeNull();
    expect(sniff(bytes('<svgx>'))).toBeNull();
    // Would hang with a backtracking pattern.
    expect(sniff(bytes('<!-- x -->'.repeat(2000), '<html>'))).toBeNull();
    expect(sniff(bytes(' '.repeat(60_000)))).toBeNull();
    expect(sniff(bytes('BM is a text file, not a bitmap'))).toBeNull();
    expect(sniff(bytes('plain text'))).toBeNull();
  });
});

describe('isAnimated', () => {
  const gif = (frames: number) => {
    // 1x1, two-colour palette; each frame with its delay block.
    const frame = [0x21, 0xf9, 4, 0, 0, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 68, 1, 0];
    const head = [1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 255, 255, 255];
    return bytes('GIF89a', head, ...Array<number[]>(frames).fill(frame), [0x3b]);
  };

  it('counts the frames of a GIF', () => {
    expect(isAnimated(gif(1), 'gif')).toBe(false);
    expect(isAnimated(gif(2), 'gif')).toBe(true);
    expect(isAnimated(gif(2).slice(0, 20), 'gif')).toBe(false);
  });

  it('knows an animated PNG, WebP and AVIF', () => {
    expect(isAnimated(bytes(PNG, [...chunk('IHDR', 13)], [...chunk('acTL', 8)]), 'png')).toBe(true);
    expect(isAnimated(bytes(PNG, [...chunk('IHDR', 13)], [...chunk('IDAT')]), 'png')).toBe(false);
    expect(isAnimated(bytes('RIFF....WEBPVP8X....', [2]), 'webp')).toBe(true);
    expect(isAnimated(bytes('RIFF....WEBPVP8X....', [0]), 'webp')).toBe(false);
    expect(isAnimated(ftyp('avis', 'avif'), 'avif')).toBe(true);
    expect(isAnimated(SAMPLES.avif, 'avif')).toBe(false);
    expect(isAnimated(SAMPLES.jpeg, 'jpeg')).toBe(false);
  });
});
