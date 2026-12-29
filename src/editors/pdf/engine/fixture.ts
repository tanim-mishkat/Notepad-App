// PDFs and pictures made in the tests, so no binary fixtures are committed.
import {
  degrees,
  PDFDocument,
  PDFName,
  PDFString,
  StandardFonts,
  type PDFPage,
} from '@cantoo/pdf-lib';
import { open } from '.';

/** pdf.js parses on this thread: Node has no web worker. */
export async function useFakeWorker() {
  const worker = 'pdfjs-dist/legacy/build/pdf.worker.mjs';
  await import(/* @vite-ignore */ worker);
}

export const toBlob = (bytes: Uint8Array) =>
  new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' });

export interface PageSpec {
  width?: number;
  height?: number;
  rotate?: number;
  /** Offset of the visible box from the media box's corner. */
  crop?: [number, number, number, number];
  text?: string[];
}

export async function makeDoc(specs: PageSpec[] = [{}]) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const { width = 300, height = 400, rotate, crop, text = [] } of specs) {
    const page = doc.addPage([width, height]);
    if (crop) page.setCropBox(...crop);
    if (rotate) page.setRotation(degrees(rotate));
    const [x, y] = crop ? [crop[0], crop[1] + crop[3]] : [0, height];
    text.forEach((line, i) =>
      page.drawText(line, { x: x + 40, y: y - 60 - i * 14, size: 12, font }),
    );
  }
  return { doc, font };
}

export const makePdf = async (specs?: PageSpec[]) =>
  toBlob(await (await makeDoc(specs)).doc.save());

/** A link annotation on `page` that leads to `target`. */
export function addLink(page: PDFPage, target: PDFPage) {
  const { context } = page.doc;
  const annot = context.register(
    context.obj({
      Type: 'Annot',
      Subtype: 'Link',
      Rect: [10, 10, 60, 30],
      Dest: [target.ref, PDFName.of('Fit')],
      P: page.ref,
    }),
  );
  page.node.addAnnot(annot);
}

export function addWebLink(page: PDFPage, url: string) {
  const { context } = page.doc;
  page.node.addAnnot(
    context.register(
      context.obj({
        Type: 'Annot',
        Subtype: 'Link',
        Rect: [10, 40, 60, 60],
        A: { Type: 'Action', S: 'URI', URI: PDFString.of(url) },
      }),
    ),
  );
}

/** The words of every page, as the engine reads them. */
export async function words(pdf: Blob): Promise<string[]> {
  const doc = await open(pdf);
  const pages: string[] = [];
  for (let i = 0; i < doc.info.pages.length; i++) {
    pages.push((await doc.text(i)).map((item) => item.text).join(' '));
  }
  doc.destroy();
  return pages;
}

/** Markers only: enough to embed, not to decode. */
export function fakeJpeg(width: number, height: number, orientation = 1, trailer = 0) {
  const short = (n: number) => [n >> 8, n & 255];
  const exif = [
    ...[...'Exif\0\0'].map((c) => c.charCodeAt(0)),
    ...[0x4d, 0x4d, 0, 42, 0, 0, 0, 8],
    ...[0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0],
    ...[0, 0, 0, 0],
    ...[...'SECRETPLACE'].map((c) => c.charCodeAt(0)),
  ];
  return new Blob(
    [
      new Uint8Array([
        ...[0xff, 0xd8],
        ...[0xff, 0xe1, ...short(exif.length + 2), ...exif],
        ...[0xff, 0xc0, 0, 17, 8, ...short(height), ...short(width), 3],
        ...[1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0],
        ...[0xff, 0xda, 0, 12, 3, 1, 0, 2, 0, 3, 0, 0, 63, 0],
        ...[0x12, 0xff, 0x00, 0x34, 0xff, 0xd9],
        ...new Array<number>(trailer).fill(7),
      ]),
    ],
    { type: 'image/jpeg' },
  );
}

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

/** A half-transparent PNG. */
export async function png(width: number, height: number) {
  const long = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const chunk = (type: string, data: number[]) => {
    const body = [...[...type].map((c) => c.charCodeAt(0)), ...data];
    let c = 0xffffffff;
    for (const byte of body) c = CRC[(c ^ byte) & 255] ^ (c >>> 8);
    return [...long(data.length), ...body, ...long((c ^ 0xffffffff) >>> 0)];
  };
  const rows = new Uint8Array(height * (1 + width * 4)).fill(128);
  for (let y = 0; y < height; y++) rows[y * (1 + width * 4)] = 0;
  const packed = new Response(
    new Blob([rows]).stream().pipeThrough(new CompressionStream('deflate')),
  );
  return new Blob(
    [
      new Uint8Array([
        ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
        ...chunk('IHDR', [...long(width), ...long(height), 8, 6, 0, 0, 0]),
        ...chunk('IDAT', [...new Uint8Array(await packed.arrayBuffer())]),
        ...chunk('IEND', []),
      ]),
    ],
    { type: 'image/png' },
  );
}
