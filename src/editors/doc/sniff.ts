// What a file is by its first bytes, whatever its name says. Pure.

export type Container = 'zip' | 'ole' | 'rtf' | 'other';

const starts = (bytes: Uint8Array, magic: number[]) => magic.every((byte, i) => bytes[i] === byte);

/** A `.docx` is a zip. One locked with a password, like an old `.doc`, is an OLE file. */
export function containerOf(bytes: Uint8Array): Container {
  if (starts(bytes, [0x50, 0x4b, 0x03, 0x04])) return 'zip';
  if (starts(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return 'ole';
  // An RTF file opens with `{\rt`.
  if (starts(bytes, [0x7b, 0x5c, 0x72, 0x74])) return 'rtf';
  return 'other';
}

/** A stream's name as an OLE directory holds it: UTF-16, low byte first. */
const utf16 = (name: string) => Uint8Array.from([...name].flatMap((c) => [c.charCodeAt(0), 0]));
const ENCRYPTED = utf16('EncryptedPackage');
/** Further than any directory of a locked document lies; beyond it the file is not searched. */
const SEARCHED = 8 * 1024 * 1024;

/** Whether an OLE file is an encrypted Office document: it holds a stream of that name. */
export function isEncrypted(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length, SEARCHED) - ENCRYPTED.length;
  // Directory entries are 128 bytes long, in sectors of 512 or 4096.
  for (let at = 512; at <= end; at += 128) {
    if (ENCRYPTED.every((byte, i) => bytes[at + i] === byte)) return true;
  }
  return false;
}

const SIGNATURES: [string, number[]][] = [
  ['image/png', [0x89, 0x50, 0x4e, 0x47]],
  ['image/jpeg', [0xff, 0xd8, 0xff]],
  ['image/gif', [0x47, 0x49, 0x46, 0x38]],
  ['image/bmp', [0x42, 0x4d]],
];

/**
 * The type a picture is served under, read from the picture: a document's own word for it
 * is not taken. Empty for what no browser draws (EMF, WMF, TIFF).
 */
export function imageType(bytes: Uint8Array): string {
  for (const [type, magic] of SIGNATURES) if (starts(bytes, magic)) return type;
  const head = String.fromCharCode(...bytes.subarray(0, 16));
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'image/webp';
  // Drawn as a picture only: no script in it runs, and it fetches nothing.
  const text = new TextDecoder().decode(bytes.subarray(0, 512)).trimStart();
  return /^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(text)
    ? 'image/svg+xml'
    : '';
}
