// A document's zip, opened no further than this device can hold.
import JSZip from 'jszip';
import { DocError } from './errors';
import { containerOf, isEncrypted } from './sniff';

/** The whole file is held in memory to be read, and its pictures a second time as they show. */
export const MAX_FILE_BYTES = 100 * 1024 * 1024;
/**
 * The text of a document, unpacked. 20 MB (about 1500 pages) measured 3 s to open on a
 * desktop and 19 s at a quarter of its speed: past this a phone would only seem to hang.
 */
export const MAX_XML_BYTES = 16 * 1024 * 1024;
/** One picture or font, unpacked. */
export const MAX_PICTURE_BYTES = 48 * 1024 * 1024;
/** The zip's list of files: room for some ten thousand of them. */
const MAX_DIRECTORY_BYTES = 1024 * 1024;

const END_OF_DIRECTORY = 0x06054b50;

/** How long the zip's list of files is, read from its end; -1 when it has none to read. */
export function directoryBytes(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The record is the last thing in the file but for a comment of at most 65535 bytes.
  const from = Math.max(0, bytes.length - 22 - 0xffff);
  for (let at = bytes.length - 22; at >= from; at--) {
    if (view.getUint32(at, true) !== END_OF_DIRECTORY) continue;
    const start = view.getUint32(at + 16, true);
    // 0xffffffff sends a reader to the 64-bit record: no document needs one.
    return start === 0xffffffff || start > at ? Infinity : at - start;
  }
  return -1;
}

/** JSZip's own stream, which its types leave out: the one way to stop part of the way in. */
interface Unpacking {
  on(event: 'data', listener: (chunk: Uint8Array) => void): Unpacking;
  on(event: 'error', listener: (error: Error) => void): Unpacking;
  on(event: 'end', listener: () => void): Unpacking;
  pause(): Unpacking;
  resume(): Unpacking;
}
type Streamed = JSZip.JSZipObject & { internalStream(type: 'uint8array'): Unpacking };

/**
 * Unpacks an entry no further than `limit` and says how long it was, or -1 once it is
 * longer: what a zip says of a size is not believed, so a few bytes that unpack to
 * gigabytes are dropped as they grow.
 */
function unpack(entry: JSZip.JSZipObject, limit: number, keep?: Uint8Array[]): Promise<number> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const stream = (entry as Streamed).internalStream('uint8array');
    stream
      .on('data', (chunk) => {
        size += chunk.length;
        if (size <= limit) return void keep?.push(chunk);
        stream.pause();
        resolve(-1);
      })
      .on('error', reject)
      .on('end', () => resolve(size))
      .resume();
  });
}

/** An entry's bytes, or nothing once they pass `limit`. */
export async function readBounded(
  entry: JSZip.JSZipObject,
  limit: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const chunks: Uint8Array[] = [];
  const size = await unpack(entry, limit, chunks);
  if (size < 0) return null;
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  return all;
}

const isXml = (name: string) => /\.(xml|rels)$/i.test(name);
/** What a relationship may name that is never read as text. */
const NOT_TEXT = /\/(image|font|hyperlink)$/;

/** A relationship's target as the library finds it in the zip. */
function entryAt(zip: JSZip, target: string, folder: string): JSZip.JSZipObject | undefined {
  const root = 'http://docx/';
  let path: string;
  try {
    path = new URL(target, root + folder).toString().slice(root.length);
  } catch {
    path = folder + target;
  }
  if (path.startsWith('/')) path = path.slice(1);
  return zip.files[path] ?? zip.files[path.replace(/\//g, '\\')];
}

/**
 * The entries a relationships file has read as text. A part is read for what the
 * relationship says it is, not for its name: `document.bin` is unpacked as readily as
 * `document.xml`.
 */
function partsNamed(zip: JSZip, name: string, xml: string): JSZip.JSZipObject[] {
  const folder = name.replace(/_rels\/[^/]*$/, '');
  const root = new DOMParser().parseFromString(xml, 'application/xml').documentElement;
  return [...root.children].flatMap((relationship) => {
    if (NOT_TEXT.test(relationship.getAttribute('Type') ?? '')) return [];
    const entry = entryAt(zip, relationship.getAttribute('Target') ?? '', folder);
    return entry && !entry.dir ? [entry] : [];
  });
}

/**
 * The zip of a `.docx`, known to be one this device can show. Throws a `DocError` that
 * says why not: locked, another format, damaged, or too large.
 */
export async function openPackage(buffer: ArrayBuffer): Promise<JSZip> {
  const bytes = new Uint8Array(buffer);
  if (bytes.length > MAX_FILE_BYTES) throw new DocError('too-large');
  const container = containerOf(bytes);
  if (container === 'ole') throw new DocError(isEncrypted(bytes) ? 'protected' : 'format');
  if (container === 'rtf') throw new DocError('format');
  if (container !== 'zip') throw new DocError('unreadable');
  const directory = directoryBytes(bytes);
  if (directory < 0) throw new DocError('unreadable');
  if (directory > MAX_DIRECTORY_BYTES) throw new DocError('too-large');

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new DocError('unreadable');
  }
  if (!zip.file('[Content_Types].xml')) {
    // An OpenDocument file is a zip as well, with these in it.
    throw new DocError(zip.file('mimetype') || zip.file('content.xml') ? 'format' : 'unreadable');
  }

  let left = MAX_XML_BYTES;
  const counted = new Set<JSZip.JSZipObject>();
  const count = async (entry: JSZip.JSZipObject, keep?: Uint8Array[]) => {
    if (counted.has(entry)) return;
    counted.add(entry);
    const size = await unpack(entry, left, keep).catch(() => {
      throw new DocError('unreadable');
    });
    if (size < 0) throw new DocError('too-large');
    left -= size;
  };
  const named: JSZip.JSZipObject[] = [];
  for (const entry of Object.values(zip.files)) {
    if (entry.dir || !isXml(entry.name)) continue;
    const relationships = /\.rels$/i.test(entry.name);
    const chunks: Uint8Array[] = [];
    await count(entry, relationships ? chunks : undefined);
    if (!relationships) continue;
    const decoder = new TextDecoder();
    const xml = chunks.map((chunk) => decoder.decode(chunk, { stream: true })).join('');
    named.push(...partsNamed(zip, entry.name, xml + decoder.decode()));
  }
  for (const entry of named) await count(entry);
  return zip;
}
