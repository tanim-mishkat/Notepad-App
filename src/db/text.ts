/** What the server can store of a text: Postgres refuses NUL and unpaired surrogates. */
export const storable = (text: string) =>
  text.replaceAll('\0', '').replace(/\p{Surrogate}/gu, '\ufffd');

/** Byte order of UTF-16 text without a BOM: Latin letters have a zero for their high byte. */
function guessUtf16(bytes: Uint8Array): string | undefined {
  const zeros = [0, 0];
  bytes.forEach((byte, i) => {
    if (byte === 0) zeros[i % 2]++;
  });
  const pairs = bytes.length / 2;
  const [high, low] = zeros.map((count) => count / pairs);
  if (low > 0.4 && high < 0.05) return 'utf-16le';
  if (high > 0.4 && low < 0.05) return 'utf-16be';
}

/** A NUL in what is not UTF-16: a picture or a program, not text. */
export function isBinary(bytes: Uint8Array): boolean {
  const bom = (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff);
  return !bom && bytes.subarray(0, 4096).includes(0) && !guessUtf16(bytes);
}

/**
 * Decodes a text file: UTF-16 by its BOM or its pattern, else UTF-8 (a few broken bytes
 * become U+FFFD), else Windows-1252.
 */
export const decodeText = (buffer: ArrayBuffer): string => decode(buffer).replaceAll('\0', '');

function decode(buffer: ArrayBuffer): string {
  let bytes = new Uint8Array(buffer);
  const startsWith = (...bom: number[]) => bom.every((byte, i) => bytes[i] === byte);

  // TextDecoder drops the UTF-16 BOM itself.
  if (startsWith(0xff, 0xfe)) return new TextDecoder('utf-16le').decode(bytes);
  if (startsWith(0xfe, 0xff)) return new TextDecoder('utf-16be').decode(bytes);
  if (startsWith(0xef, 0xbb, 0xbf)) bytes = bytes.subarray(3);
  const utf16 = guessUtf16(bytes);
  if (utf16) return new TextDecoder(utf16).decode(bytes);

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    const text = new TextDecoder('utf-8').decode(bytes);
    return looksLikeUtf8(text) ? text : new TextDecoder('windows-1252').decode(bytes);
  }
}

/** Other encodings hardly ever form valid UTF-8 sequences; a damaged file has mostly them. */
function looksLikeUtf8(text: string): boolean {
  let valid = 0;
  let broken = 0;
  for (const character of text) {
    if (character === '\ufffd') broken++;
    else if (character > '\x7f') valid++;
  }
  return valid > broken * 4;
}
