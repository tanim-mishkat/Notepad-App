import { SheetError } from './types';

// Workbooks are zips. They are unpacked here, with limits, before any parser sees them: a
// small file can unpack to gigabytes.

export type Entries = Map<string, Uint8Array<ArrayBuffer>>;

const MAX_ENTRIES = 5000;
export const MAX_UNZIPPED = 250 * 2 ** 20;

const unreadable = (): never => {
  throw new SheetError('unreadable');
};

/** Never holds more than the `size` the zip declares. */
async function inflate(data: Uint8Array<ArrayBuffer>, size: number) {
  const out = new Uint8Array(size);
  const reader = new Blob([data])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw'))
    .getReader();
  let at = 0;
  for (;;) {
    const { done, value } = await reader.read().catch(unreadable);
    if (done) break;
    if (at + value.length > size) unreadable();
    out.set(value, at);
    at += value.length;
  }
  return at === size ? out : unreadable();
}

export async function unzip(bytes: Uint8Array<ArrayBuffer>): Promise<Entries> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  // The end record, behind which only a comment of at most 64 KB can follow.
  let end = bytes.length - 22;
  while (end >= 0 && end > bytes.length - 65_558 && u32(end) !== 0x06054b50) end--;
  if (end < 0 || u32(end) !== 0x06054b50) unreadable();
  const count = u16(end + 10);
  if (count > MAX_ENTRIES) throw new SheetError('too-large');

  const directory: { name: string; data: Uint8Array<ArrayBuffer>; method: number; size: number }[] =
    [];
  let at = u32(end + 16);
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > bytes.length || u32(at) !== 0x02014b50) unreadable();
    if (u16(at + 8) & 1) throw new SheetError('password-protected');
    const method = u16(at + 10);
    const packed = u32(at + 20);
    const size = u32(at + 24);
    const nameLength = u16(at + 28);
    const local = u32(at + 42);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    total += size;
    if (total > MAX_UNZIPPED) throw new SheetError('too-large');
    if (local + 30 > bytes.length || u32(local) !== 0x04034b50) unreadable();
    const start = local + 30 + u16(local + 26) + u16(local + 28);
    if (start + packed > bytes.length) unreadable();
    directory.push({ name, data: bytes.subarray(start, start + packed), method, size });
    at += 46 + nameLength + u16(at + 30) + u16(at + 32);
  }

  const entries: Entries = new Map();
  for (const { name, data, method, size } of directory) {
    if (method === 8) entries.set(name, await inflate(data, size));
    else if (method === 0 && data.length === size) entries.set(name, data);
    else unreadable();
  }
  return entries;
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});

function crc32(data: Uint8Array) {
  let crc = -1;
  for (let i = 0; i < data.length; i++) crc = CRC[(crc ^ data[i]!) & 255]! ^ (crc >>> 8);
  return ~crc >>> 0;
}

const deflate = async (data: Uint8Array<ArrayBuffer>) =>
  new Uint8Array(
    await new Response(
      new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw')),
    ).arrayBuffer(),
  );

/** A zip in the order given. `stored` names are left uncompressed, or all of them. */
export async function zip(
  entries: Entries,
  stored: (name: string) => boolean = () => false,
): Promise<Uint8Array<ArrayBuffer>> {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  const central: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const method = stored(name) ? 0 : 8;
    const packed = method ? await deflate(data) : data;
    const label = new TextEncoder().encode(name);
    const header = (length: number, signature: number, at: number) => {
      const bytes = new Uint8Array(length + label.length);
      const view = new DataView(bytes.buffer);
      view.setUint32(0, signature, true);
      view.setUint16(at, 20, true);
      view.setUint16(at + 2, 0x0800, true); // UTF-8 names.
      view.setUint16(at + 4, method, true);
      view.setUint16(at + 8, 0x21, true); // 1 January 1980, so equal books give equal files.
      view.setUint32(at + 10, crc32(data), true);
      view.setUint32(at + 14, packed.length, true);
      view.setUint32(at + 18, data.length, true);
      view.setUint16(at + 22, label.length, true);
      bytes.set(label, length);
      return { bytes, view };
    };
    const local = header(30, 0x04034b50, 4).bytes;
    const entry = header(46, 0x02014b50, 6);
    entry.view.setUint16(4, 20, true);
    entry.view.setUint32(42, offset, true);
    central.push(entry.bytes);
    parts.push(local, packed);
    offset += local.length + packed.length;
  }
  const size = central.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const view = new DataView(end.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(8, entries.size, true);
  view.setUint16(10, entries.size, true);
  view.setUint32(12, size, true);
  view.setUint32(16, offset, true);
  return new Uint8Array(await new Blob([...parts, ...central, end]).arrayBuffer());
}
