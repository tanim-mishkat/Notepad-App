// Reads a JPEG's markers, without decoding it.

export interface Jpeg {
  width: number;
  height: number;
  components: number;
  precision: number;
  /** How it is coded. PDF readers are sure to decode 0, 1 and 2 only. */
  frame: number;
  /** EXIF orientation of the stored pixels, 1 to 8. */
  orientation: number;
  /** The ICC colour profile, which a PDF holds beside the picture rather than in it. */
  profile?: Uint8Array<ArrayBuffer>;
  /** The picture alone: only what decoding it takes, and nothing after it. */
  bytes: Uint8Array<ArrayBuffer>;
}

const ascii = (bytes: Uint8Array, at: number, length: number) =>
  String.fromCharCode(...bytes.subarray(at, at + length));

function orientationIn(segment: Uint8Array): number {
  try {
    const view = new DataView(segment.buffer, segment.byteOffset, segment.byteLength);
    const tiff = 10; // marker, length, "Exif\0\0"
    const little = view.getUint16(tiff) === 0x4949;
    const directory = tiff + view.getUint32(tiff + 4, little);
    const count = view.getUint16(directory, little);
    for (let i = 0; i < count; i++) {
      const entry = directory + 2 + i * 12;
      if (view.getUint16(entry, little) !== 0x0112) continue;
      const value = view.getUint16(entry + 8, little);
      return value >= 1 && value <= 8 ? value : 1;
    }
  } catch {
    // A tag that points outside its segment says nothing.
  }
  return 1;
}

/** Where the compressed data that starts at `at` ends: at the next real marker. */
function scanEnd(bytes: Uint8Array, at: number): number {
  for (let i = bytes.indexOf(0xff, at); i >= 0; i = bytes.indexOf(0xff, i + 1)) {
    const next = bytes[i + 1];
    // A stuffed byte, a restart marker or padding.
    if (next !== 0 && next !== 0xff && !(next >= 0xd0 && next <= 0xd7)) return i;
  }
  return bytes.length;
}

interface Segment {
  marker: number;
  /** Where its `FF` is, where it ends, and where the data after a scan header ends. */
  at: number;
  end: number;
  next: number;
  /** Bytes that belong to no segment came before it. */
  stray: boolean;
}

/** The segments of a JPEG in order, over stray bytes and up to where it is cut off. */
function* segments(bytes: Uint8Array): Generator<Segment> {
  let from = 2;
  for (;;) {
    const at = bytes.indexOf(0xff, from);
    if (at < 0 || at + 1 >= bytes.length) return;
    const marker = bytes[at + 1];
    const stray = at !== from;
    // Padding.
    if (marker === 0xff) {
      from = at + 1;
      continue;
    }
    if (marker === 0xd9) {
      yield { marker, at, end: at + 2, next: at + 2, stray };
      return;
    }
    const end = at + 2 + ((bytes[at + 2] << 8) | bytes[at + 3]);
    if (!(end >= at + 4 && end <= bytes.length)) return;
    from = marker === 0xda ? scanEnd(bytes, end) : end;
    yield { marker, at, end, next: from, stray };
  }
}

/** How a JPEG is coded, the `frame` of `Jpeg`; nothing if the bytes do not get that far. */
export function jpegFrame(bytes: Uint8Array): number | undefined {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return;
  for (const { marker } of segments(bytes)) if (isFrame(marker)) return marker - 0xc0;
}

/** Huffman and arithmetic tables, scan, quantization tables, line count, restart interval. */
const NEEDED = [0xc4, 0xcc, 0xda, 0xdb, 0xdc, 0xdd];

/** Start of frame, apart from the tables that share the range. */
const isFrame = (marker: number) =>
  marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);

/**
 * What of a segment goes on: an allow-list, so nothing private rides along in a segment no
 * one thought of. Of the application segments only the two that say how to read the colours,
 * cut to their fixed fields: JFIF without its thumbnail, and Adobe's.
 */
function keep(marker: number, segment: Uint8Array): Uint8Array | undefined {
  if (NEEDED.includes(marker) || isFrame(marker)) return segment;
  if (marker === 0xe0 && ascii(segment, 4, 5) === 'JFIF\0' && segment.length >= 18) {
    return new Uint8Array([0xff, 0xe0, 0, 16, ...segment.subarray(4, 16), 0, 0]);
  }
  if (marker === 0xee && ascii(segment, 4, 5) === 'Adobe' && segment.length >= 16) {
    return new Uint8Array([0xff, 0xee, 0, 14, ...segment.subarray(4, 16)]);
  }
}

function concat(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const whole = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  parts.reduce((offset, part) => (whole.set(part, offset), offset + part.length), 0);
  return whole;
}

/** `null` for anything that is not a whole JPEG. */
export function readJpeg(bytes: Uint8Array): Jpeg | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const parts = [bytes.subarray(0, 2)];
  let frame: Pick<Jpeg, 'width' | 'height' | 'components' | 'precision' | 'frame'> | undefined;
  let orientation = 1;
  // A large profile is split over several segments, in order.
  const profile: Uint8Array[] = [];
  for (const { marker, at, end, next, stray } of segments(bytes)) {
    if (stray) return null;
    if (marker === 0xd9) {
      if (!frame?.width || !frame.height) return null;
      parts.push(bytes.subarray(at, end));
      return {
        ...frame,
        orientation,
        profile: profile.length ? concat(profile) : undefined,
        bytes: concat(parts),
      };
    }
    const segment = bytes.subarray(at, end);
    if (marker === 0xe1 && ascii(bytes, at + 4, 4) === 'Exif') orientation = orientationIn(segment);
    // After the marker and length: "ICC_PROFILE\0", a sequence number and a count.
    if (marker === 0xe2 && ascii(bytes, at + 4, 11) === 'ICC_PROFILE') {
      profile.push(segment.subarray(18));
    }
    const kept = keep(marker, segment);
    if (kept) parts.push(kept);
    if (isFrame(marker)) {
      frame = {
        frame: marker - 0xc0,
        precision: bytes[at + 4],
        height: (bytes[at + 5] << 8) | bytes[at + 6],
        width: (bytes[at + 7] << 8) | bytes[at + 8],
        components: bytes[at + 9],
      };
    }
    // The compressed data of a scan.
    if (next > end) parts.push(bytes.subarray(end, next));
  }
  return null;
}
