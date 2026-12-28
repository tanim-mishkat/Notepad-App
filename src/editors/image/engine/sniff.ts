import type { InFormat } from './types';

/** Enough of a file to identify it, comments before an SVG root included. */
export const SNIFF_BYTES = 64 * 1024;

const ascii = (bytes: Uint8Array, start: number, end: number) =>
  String.fromCharCode(...bytes.subarray(start, end));

const startsWith = (bytes: Uint8Array, signature: number[]) =>
  signature.every((byte, i) => bytes[i] === byte);

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const BMP_HEADERS = [12, 40, 52, 56, 108, 124];
const HEIC_BRANDS = ['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1'];

/** Brands listed by the `ftyp` box that opens AVIF and HEIC files. */
function brands(bytes: Uint8Array): string[] {
  if (ascii(bytes, 4, 8) !== 'ftyp') return [];
  const end = Math.min(bytes.length, new DataView(bytes.buffer, bytes.byteOffset).getUint32(0));
  const found = [ascii(bytes, 8, 12)];
  for (let at = 16; at + 4 <= end; at += 4) found.push(ascii(bytes, at, at + 4));
  return found;
}

// Each part can match in one way only, so a failed match costs no backtracking.
const QUOTED = `"[^"]*"|'[^']*'`;
const COMMENT = String.raw`<!--[^-]*(?:-(?!->)[^-]*)*-->`;
const INSTRUCTION = String.raw`<\?[^?]*(?:\?(?!>)[^?]*)*\?>`;
/** A run of characters, taken whole or not at all. */
const run = (set: string) => `${set}+(?!${set})`;
// A `]` or `>` inside quotes or a comment ends nothing.
const SUBSET = String.raw`\[(?:${run(`[^\\]"'<]`)}|${QUOTED}|${COMMENT}|${INSTRUCTION}|<(?!!--|\?))*\]`;
const DOCTYPE = String.raw`<!DOCTYPE(?:${run(`[^>["']`)}|${QUOTED}|${SUBSET})*>`;
const XML_PROLOG = new RegExp(String.raw`^(?:\s+|${INSTRUCTION}|${COMMENT}|${DOCTYPE})`, 'i');

function isSvg(bytes: Uint8Array): boolean {
  const utf16 = startsWith(bytes, [0xff, 0xfe])
    ? 'utf-16le'
    : startsWith(bytes, [0xfe, 0xff])
      ? 'utf-16be'
      : null;
  let text = new TextDecoder(utf16 ?? 'utf-8').decode(bytes);
  // One piece at a time: a single repeated pattern can backtrack without end.
  for (let skip = XML_PROLOG.exec(text); skip; skip = XML_PROLOG.exec(text)) {
    text = text.slice(skip[0].length);
  }
  return /^<(?:[\w-]+:)?svg[\s/>]/.test(text);
}

/** The format of a file from its first bytes, whatever its name says. */
export function sniff(bytes: Uint8Array): InFormat | null {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (startsWith(bytes, PNG)) return 'png';
  if (/^GIF8[79]a/.test(ascii(bytes, 0, 6))) return 'gif';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'webp';
  if (ascii(bytes, 0, 2) === 'BM' && BMP_HEADERS.includes(bytes[14])) return 'bmp';
  const found = brands(bytes);
  if (found.some((brand) => brand === 'avif' || brand === 'avis')) return 'avif';
  if (found.some((brand) => HEIC_BRANDS.includes(brand))) return 'heic';
  return isSvg(bytes) ? 'svg' : null;
}

/** Counts GIF frames, stopping at the second. */
function gifFrames(bytes: Uint8Array): number {
  const palette = (flags: number) => (flags & 0x80 ? 3 << ((flags & 7) + 1) : 0);
  let at = 13 + palette(bytes[10]);
  let frames = 0;
  const skipBlocks = () => {
    while (bytes[at]) at += bytes[at] + 1;
    at++;
  };
  while (at < bytes.length && frames < 2) {
    if (bytes[at] === 0x21) {
      at += 2;
    } else if (bytes[at] === 0x2c) {
      frames++;
      at += 11 + palette(bytes[at + 9]);
    } else {
      break;
    }
    skipBlocks();
  }
  return frames;
}

/** An animated PNG announces itself in a chunk before the pixels. */
function isApng(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = PNG.length; at + 8 <= bytes.length; at += 12 + view.getUint32(at)) {
    const type = ascii(bytes, at + 4, at + 8);
    if (type === 'acTL') return true;
    if (type === 'IDAT') break;
  }
  return false;
}

/** Whether there is more than the first frame. GIF needs the whole file, others its start. */
export function isAnimated(bytes: Uint8Array, format: InFormat): boolean {
  switch (format) {
    case 'gif':
      return gifFrames(bytes) > 1;
    case 'png':
      return isApng(bytes);
    case 'webp':
      return ascii(bytes, 12, 16) === 'VP8X' && (bytes[20] & 2) !== 0;
    case 'avif':
    case 'heic':
      return brands(bytes).some((brand) => ['avis', 'msf1', 'hevc', 'hevx'].includes(brand));
    default:
      return false;
  }
}
