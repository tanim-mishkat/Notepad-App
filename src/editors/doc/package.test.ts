import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { docxBytes, rel, relationships } from './docx.fixture';
import { directoryBytes, MAX_XML_BYTES, openPackage, readBounded } from './package';

const buffer = (bytes: Uint8Array) =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
const open = async (bytes: Uint8Array) => openPackage(buffer(bytes));
const code = (bytes: Uint8Array) =>
  open(bytes).then(
    () => 'open',
    (error: { name: string; code: string }) => `${error.name}:${error.code}`,
  );
const text = (value: string) => new TextEncoder().encode(value);
const zipOf = (files: Record<string, string | Uint8Array>) => {
  const zip = new JSZip();
  for (const [path, content] of Object.entries(files)) zip.file(path, content);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
};

describe('openPackage', () => {
  it('opens a Word file', async () => {
    const zip = await open(await docxBytes());
    expect(zip.file('word/document.xml')).not.toBeNull();
  });

  it('says what a file is when it is not one', async () => {
    const ole = new Uint8Array(1536);
    ole.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    expect(await code(ole)).toBe('DocError:format');
    ole.set(
      [...'EncryptedPackage'].flatMap((char) => [char.charCodeAt(0), 0]),
      1024,
    );
    expect(await code(ole)).toBe('DocError:protected');
    expect(await code(text('{\\rtf1 Hello}'))).toBe('DocError:format');
    expect(await code(await zipOf({ mimetype: 'application/vnd.oasis.opendocument.text' }))).toBe(
      'DocError:format',
    );
  });

  it('says a damaged file cannot be read', async () => {
    expect(await code(new Uint8Array())).toBe('DocError:unreadable');
    expect(await code(text('Hello'))).toBe('DocError:unreadable');
    expect(await code(await zipOf({ 'a.txt': 'no document' }))).toBe('DocError:unreadable');
    const whole = await docxBytes();
    expect(await code(whole.subarray(0, whole.length - 40))).toBe('DocError:unreadable');
    // Cut in the middle of what it holds.
    const broken = whole.slice();
    broken.fill(0xff, 60, 400);
    expect(await code(broken)).toMatch(/^DocError:/);
  });

  it('refuses text that unpacks to more than a device should hold', async () => {
    const bomb = new Uint8Array(MAX_XML_BYTES + 1);
    const packed = await docxBytes({ files: { 'word/document.xml': bomb } });
    // A few kilobytes on disk.
    expect(packed.length).toBeLessThan(100_000);
    expect(await code(packed)).toBe('DocError:too-large');
  });

  it('counts all the text together, and a part by what it is, not what it is called', async () => {
    const half = new Uint8Array(MAX_XML_BYTES / 2 + 1);
    const split = await docxBytes({
      files: { 'word/header1.xml': half, 'word/footer1.xml': half },
    });
    expect(await code(split)).toBe('DocError:too-large');

    const named = await docxBytes({
      files: {
        '_rels/.rels': relationships(rel('rId1', 'officeDocument', 'word/document.bin')),
        'word/document.bin': new Uint8Array(MAX_XML_BYTES + 1),
      },
    });
    expect(await code(named)).toBe('DocError:too-large');
    // A picture of that size is not text, and is measured when it is read.
    const pictured = await docxBytes({
      rels: rel('rId5', 'image', 'media/big.png'),
      files: { 'word/media/big.png': new Uint8Array(MAX_XML_BYTES + 1) },
    });
    expect(await code(pictured)).toBe('open');
  });

  it('refuses a list of files too long to read', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 12_000; i++) files[`word/${'x'.repeat(60)}${i}.bin`] = '';
    expect(await code(await docxBytes({ files }))).toBe('DocError:too-large');
  });
});

describe('directoryBytes', () => {
  it('reads the length of the list of files from the end of the zip', async () => {
    const bytes = await zipOf({ 'a.txt': 'a', 'b.txt': 'b' });
    // Two entries of 46 bytes and their names.
    expect(directoryBytes(bytes)).toBe(2 * (46 + 5));
    expect(directoryBytes(new Uint8Array(10))).toBe(-1);
    expect(directoryBytes(new Uint8Array(100))).toBe(-1);
  });

  it('does not follow a list said to begin past its own end, or in 64 bits', async () => {
    const bytes = await zipOf({ 'a.txt': 'a' });
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    view.setUint32(bytes.length - 22 + 16, 0xffffffff, true);
    expect(directoryBytes(bytes)).toBe(Infinity);
    view.setUint32(bytes.length - 22 + 16, bytes.length, true);
    expect(directoryBytes(bytes)).toBe(Infinity);
  });
});

describe('readBounded', () => {
  it('reads an entry whole, or not at all once it is past the limit', async () => {
    const zip = await JSZip.loadAsync(await zipOf({ 'a.bin': new Uint8Array(200_000).fill(7) }));
    const entry = zip.file('a.bin')!;
    const whole = await readBounded(entry, 200_000);
    expect(whole).toHaveLength(200_000);
    expect(whole!.every((byte) => byte === 7)).toBe(true);
    expect(await readBounded(entry, 199_999)).toBeNull();
    expect(await readBounded(entry, 10)).toBeNull();
  });
});
