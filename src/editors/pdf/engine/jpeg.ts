// Reads a JPEG's markers, without decoding it.

export interface Jpeg {
  width: number;
  height: number;
  components: number;
  precision: number;
  /** EXIF orientation of the stored pixels, 1 to 8. */
  orientation: number;
  /** The ICC colour profile, which a PDF holds beside the picture rather than in it. */
  profile?: Uint8Array<ArrayBuffer>;
  /** The picture alone: no EXIF, XMP, profile, comments or data after it. */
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

function concat(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const whole = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  parts.reduce((offset, part) => (whole.set(part, offset), offset + part.length), 0);
  return whole;
}

/** `null` for anything that is not a whole JPEG. */
export function readJpeg(bytes: Uint8Array): Jpeg | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const parts = [bytes.subarray(0, 2)];
  let frame: Pick<Jpeg, 'width' | 'height' | 'components' | 'precision'> | undefined;
  let orientation = 1;
  // A large profile is split over several segments, in order.
  const profile: Uint8Array[] = [];
  let at = 2;
  while (at + 1 < bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    if (marker === 0xff) {
      at++;
      continue;
    }
    if (marker === 0xd9) {
      if (!frame?.width || !frame.height) return null;
      parts.push(bytes.subarray(at, at + 2));
      return {
        ...frame,
        orientation,
        profile: profile.length ? concat(profile) : undefined,
        bytes: concat(parts),
      };
    }
    const end = at + 2 + ((bytes[at + 2] << 8) | bytes[at + 3]);
    if (!(end >= at + 4 && end <= bytes.length)) return null;
    const segment = bytes.subarray(at, end);
    if (marker === 0xe1 && ascii(bytes, at + 4, 4) === 'Exif') orientation = orientationIn(segment);
    // After the marker and length: "ICC_PROFILE\0", a sequence number and a count.
    if (marker === 0xe2 && ascii(bytes, at + 4, 11) === 'ICC_PROFILE') {
      profile.push(segment.subarray(18));
    }
    // APP1 is EXIF and XMP, APP2 the profile and more pictures, APP13 IPTC.
    if (![0xe1, 0xe2, 0xed, 0xfe].includes(marker)) parts.push(segment);
    // Start of frame, apart from the tables that share the range.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      frame = {
        precision: bytes[at + 4],
        height: (bytes[at + 5] << 8) | bytes[at + 6],
        width: (bytes[at + 7] << 8) | bytes[at + 8],
        components: bytes[at + 9],
      };
    }
    at = end;
    if (marker === 0xda) {
      const next = scanEnd(bytes, at);
      parts.push(bytes.subarray(at, next));
      at = next;
    }
  }
  return null;
}
