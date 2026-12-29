import { describe, expect, it } from 'vitest';
import { HOSTILE_SVG, PNG } from './docx.fixture';
import { containerOf, imageType, isEncrypted } from './sniff';

const bytes = (...values: number[]) => Uint8Array.from(values);
const text = (value: string) => new TextEncoder().encode(value);
const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

/** An OLE file with one directory entry of this name in its second sector. */
function ole(stream: string, at = 512) {
  const file = new Uint8Array(at + 512);
  file.set(OLE);
  file.set(
    [...stream].flatMap((char) => [char.charCodeAt(0), 0]),
    at,
  );
  return file;
}

describe('containerOf', () => {
  it('knows a file by its first bytes', () => {
    expect(containerOf(bytes(0x50, 0x4b, 0x03, 0x04, 0))).toBe('zip');
    expect(containerOf(bytes(...OLE, 0))).toBe('ole');
    expect(containerOf(text('{\\rtf1\\ansi Hello}'))).toBe('rtf');
    expect(containerOf(text('Hello'))).toBe('other');
    expect(containerOf(new Uint8Array())).toBe('other');
    // An empty zip, or one that begins elsewhere, is no document.
    expect(containerOf(bytes(0x50, 0x4b, 0x05, 0x06))).toBe('other');
  });
});

describe('isEncrypted', () => {
  it('finds the stream a locked Office file keeps its contents in', () => {
    expect(isEncrypted(ole('EncryptedPackage'))).toBe(true);
    expect(isEncrypted(ole('EncryptedPackage', 4096 + 128))).toBe(true);
  });

  it('is not fooled by an old .doc, nor by the name in its text', () => {
    expect(isEncrypted(ole('WordDocument'))).toBe(false);
    const written = ole('WordDocument');
    written.set(text('EncryptedPackage'), 700);
    expect(isEncrypted(written)).toBe(false);
    expect(isEncrypted(bytes(...OLE))).toBe(false);
  });
});

describe('imageType', () => {
  it('reads the kind from the picture', () => {
    expect(imageType(PNG)).toBe('image/png');
    expect(imageType(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe('image/jpeg');
    expect(imageType(text('GIF89a'))).toBe('image/gif');
    expect(imageType(text('BM....'))).toBe('image/bmp');
    expect(imageType(text('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(imageType(text(HOSTILE_SVG))).toBe('image/svg+xml');
    expect(imageType(text('<?xml version="1.0"?>\n<!-- made --><svg viewBox="0 0 1 1"/>'))).toBe(
      'image/svg+xml',
    );
  });

  it('has no word for what a browser cannot draw, or should not', () => {
    // EMF, and a page of HTML under a picture's name.
    expect(imageType(bytes(1, 0, 0, 0, 0x6c, 0, 0, 0))).toBe('');
    expect(imageType(text('<html><script>1</script></html>'))).toBe('');
    expect(imageType(text('<!DOCTYPE html><svg>'))).toBe('');
    expect(imageType(new Uint8Array())).toBe('');
  });
});
