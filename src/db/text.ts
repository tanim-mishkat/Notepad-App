/** Decodes a text file: UTF-16 by its BOM, else UTF-8, else Windows-1252. */
export function decodeText(buffer: ArrayBuffer): string {
  let bytes = new Uint8Array(buffer);
  const startsWith = (...bom: number[]) => bom.every((byte, i) => bytes[i] === byte);

  // TextDecoder drops the UTF-16 BOM itself.
  if (startsWith(0xff, 0xfe)) return new TextDecoder('utf-16le').decode(bytes);
  if (startsWith(0xfe, 0xff)) return new TextDecoder('utf-16be').decode(bytes);
  if (startsWith(0xef, 0xbb, 0xbf)) bytes = bytes.subarray(3);

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}
