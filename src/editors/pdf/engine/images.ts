// Pictures into PDFs, for whole pages and for stamps.
import {
  concatTransformationMatrix,
  drawObject,
  PDFDocument,
  PDFName,
  PDFStream,
  popGraphicsState,
  pushGraphicsState,
  type PDFImage,
  type PDFPage,
} from '@cantoo/pdf-lib';
import { probe, processImage } from '../../image/engine';
import { readJpeg, type Jpeg } from '../../image/engine/jpeg';
import { createSurface, release } from '../../image/engine/render';
import { SNIFF_BYTES, sniff } from '../../image/engine/sniff';
import { abortError, ImageError } from '../../image/engine/types';
import { imageMatrix } from './geometry';
import { breathe } from './queue';
import {
  MAX_WRITE_BYTES,
  PdfError,
  readBytes,
  type ImagesToPdfOptions,
  type Rect,
  type Size,
} from './types';
import { save } from './writer';

export const PRINT_DPI = 300;
/** The long side of A4 at 300 dpi: more than any page here needs. */
const MAX_SIDE = 3508;
const JPEG_QUALITY = 0.9;

export interface Picture {
  bytes: Uint8Array<ArrayBuffer>;
  png: boolean;
  orientation: number;
  /** The upright size of the file given, before any reduction. */
  natural: Size;
  /** A JPEG's colour profile, without which a wide-gamut photo looks faded. */
  profile?: Uint8Array;
}

/** The size in pixels wanted of a picture; vector pictures may be enlarged to it. */
export type Wanted = (natural: Size, vector: boolean) => Size;

export const scaled = ({ width, height }: Size, scale: number): Size => ({
  width: Math.max(1, Math.round(width * scale)),
  height: Math.max(1, Math.round(height * scale)),
});

export const withinSide = (size: Size, max = MAX_SIDE) =>
  scaled(size, Math.min(1, max / Math.max(size.width, size.height)));

const ascii = (bytes: Uint8Array, at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));

/**
 * The size of a PNG that can be embedded as it is. Nothing if the browser has to read it:
 * it says how it is turned, or in what colours, which a PDF would not take along.
 */
function pngSize(bytes: Uint8Array): Size | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let decode = false;
  let whole = false;
  for (let at = 8; at + 8 <= bytes.length; at += 12 + view.getUint32(at)) {
    const type = ascii(bytes, at + 4);
    decode ||= type === 'eXIf' || type === 'iCCP' || type === 'cICP';
    whole ||= type === 'IEND';
  }
  if (!whole) throw new PdfError('bad-image');
  return decode ? undefined : { width: view.getUint32(16), height: view.getUint32(20) };
}

/** Looked at in strips, so a large picture needs no second full copy. */
async function isOpaque(blob: Blob): Promise<boolean> {
  const bitmap = await createImageBitmap(blob);
  const surface = createSurface({ width: bitmap.width, height: Math.min(256, bitmap.height) });
  try {
    const { width, height } = surface.canvas;
    for (let y = 0; y < bitmap.height; y += height) {
      surface.ctx.clearRect(0, 0, width, height);
      surface.ctx.drawImage(bitmap, 0, -y);
      const rows = Math.min(height, bitmap.height - y);
      const { data } = surface.ctx.getImageData(0, 0, width, rows);
      for (let i = 3; i < data.length; i += 4) if (data[i] < 255) return false;
    }
    return true;
  } finally {
    bitmap.close();
    release(surface);
  }
}

/** Not worth a lossy step: up to 375 dpi, which keeps a 12 MP photo as it is on A4. */
const close = (size: Size, wanted: Size) =>
  size.width <= wanted.width * 1.25 && size.height <= wanted.height * 1.25;

/** A JPEG that goes in as it is. */
function jpegPicture(jpeg: Jpeg, orientation: number, natural: Size): Picture {
  const { bytes, profile, components } = jpeg;
  // A profile for another number of channels would make the page unreadable.
  const fits = profile && ascii(profile, 16) === (components === 1 ? 'GRAY' : 'RGB ');
  return { bytes, png: false, orientation, natural, profile: fits ? profile : undefined };
}

/** The engine's "cannot read" is this package's `bad-image`; its other errors say more. */
const refused = (error: unknown) =>
  error instanceof ImageError && error.code === 'unreadable' ? new PdfError('bad-image') : error;

/**
 * A picture ready to embed. JPEG and PNG of a sensible size go in as they are, their private
 * data removed; the rest goes through the image engine.
 */
async function toPicture(blob: Blob, wanted: Wanted, signal?: AbortSignal): Promise<Picture> {
  const head = new Uint8Array(await blob.slice(0, SNIFF_BYTES).arrayBuffer());
  const format = sniff(head);
  if (!format) throw new PdfError('bad-image');

  if (format === 'jpeg') {
    // `null` where the file is damaged. The browser often shows such a file all the same.
    const jpeg = readJpeg(await readBytes(blob, MAX_WRITE_BYTES));
    const { width, height } = !jpeg
      ? await probe(blob)
      : jpeg.orientation > 4
        ? { width: jpeg.height, height: jpeg.width }
        : jpeg;
    const natural = { width, height };
    const size = wanted(natural, false);
    // CMYK and 12-bit go through the browser, which writes them as ordinary JPEGs. The
    // engine refuses lossless and arithmetic coding.
    const ordinary = jpeg && jpeg.frame <= 2 && jpeg.precision === 8 && jpeg.components !== 4;
    if (ordinary && close(natural, size)) return jpegPicture(jpeg, jpeg.orientation, natural);
    const result = await processImage(
      blob,
      { resize: close(natural, size) ? natural : size },
      { format: 'jpeg', quality: JPEG_QUALITY },
      signal,
    );
    const written = readJpeg(await readBytes(result.blob, MAX_WRITE_BYTES));
    if (!written) throw new PdfError('bad-image');
    return jpegPicture(written, 1, natural);
  }

  if (format === 'png') {
    const bytes = await readBytes(blob, MAX_WRITE_BYTES);
    const natural = pngSize(bytes);
    if (natural && close(natural, wanted(natural, false))) {
      return { bytes, png: true, orientation: 1, natural };
    }
  }

  const { width, height } = await probe(blob);
  const natural = { width, height };
  const vector = format === 'svg';
  const size = wanted(natural, vector);
  const resize = vector || !close(natural, size) ? size : undefined;
  const { blob: png } = await processImage(blob, { resize }, { format: 'png' }, signal);
  const opaque = format !== 'png' && (await isOpaque(png));
  const output = opaque
    ? (await processImage(png, {}, { format: 'jpeg', quality: JPEG_QUALITY }, signal)).blob
    : png;
  const bytes = await readBytes(output, MAX_WRITE_BYTES);
  return { bytes, png: !opaque, orientation: 1, natural };
}

export const readPicture = (blob: Blob, wanted: Wanted, signal?: AbortSignal): Promise<Picture> =>
  toPicture(blob, wanted, signal).catch((error) => {
    throw refused(error);
  });

export async function embedPicture(doc: PDFDocument, picture: Picture): Promise<PDFImage> {
  try {
    const image = picture.png
      ? await doc.embedPng(picture.bytes)
      : await doc.embedJpg(picture.bytes);
    await image.embed();
    if (picture.profile) {
      const profile = doc.context.register(
        doc.context.flateStream(picture.profile, {
          N: ascii(picture.profile, 16) === 'GRAY' ? 1 : 3,
        }),
      );
      const space = doc.context.obj([PDFName.of('ICCBased'), profile]);
      doc.context.lookup(image.ref, PDFStream).dict.set(PDFName.of('ColorSpace'), space);
    }
    return image;
  } catch (error) {
    if (error instanceof RangeError) throw new PdfError('too-large');
    throw new PdfError('bad-image');
  }
}

/** `rect` is in the page's current coordinates, y up. */
export function drawPicture(page: PDFPage, image: PDFImage, orientation: number, rect: Rect) {
  const name = page.node.newXObject('Image', image.ref);
  page.pushOperators(
    pushGraphicsState(),
    concatTransformationMatrix(...imageMatrix(orientation, rect)),
    drawObject(name),
    popGraphicsState(),
  );
}

const PAGES = { a4: [595.28, 841.89], letter: [612, 792] };

/** The page for a picture and where on it the picture goes. */
export function layout(natural: Size, vector: boolean, { page, margin = 0 }: ImagesToPdfOptions) {
  if (page === 'fit') {
    const points = withinSide(natural);
    // A drawing is made at print resolution, whatever its size on the page.
    const sharp = scaled(points, PRINT_DPI / 72);
    const pixels = vector ? withinSide(sharp) : points;
    const size = { width: points.width + 2 * margin, height: points.height + 2 * margin };
    return { size, rect: { x: margin, y: margin, ...points }, pixels };
  }
  const [short, long] = PAGES[page];
  const size =
    natural.width > natural.height
      ? { width: long, height: short }
      : { width: short, height: long };
  const box = { width: size.width - 2 * margin, height: size.height - 2 * margin };
  if (box.width <= 0 || box.height <= 0) throw new PdfError('invalid');
  const scale = Math.min(box.width / natural.width, box.height / natural.height);
  const width = natural.width * scale;
  const height = natural.height * scale;
  const rect = { x: (size.width - width) / 2, y: (size.height - height) / 2, width, height };
  const print = scaled(rect, PRINT_DPI / 72);
  const pixels = vector || print.width < natural.width ? print : natural;
  return { size, rect, pixels };
}

export async function imagesToPdf(
  images: Blob[],
  options: ImagesToPdfOptions,
  signal?: AbortSignal,
): Promise<Blob> {
  const { margin = 0 } = options;
  if (!images.length) throw new PdfError('empty');
  if (!(margin >= 0 && margin <= 1000)) throw new PdfError('invalid');
  const doc = await PDFDocument.create();
  let total = 0;
  for (const blob of images) {
    await breathe(signal);
    let picture: Picture;
    try {
      const wanted: Wanted = (natural, vector) => layout(natural, vector, options).pixels;
      picture = await readPicture(blob, wanted, signal);
    } catch (error) {
      if (signal?.aborted) throw abortError();
      if (error instanceof PdfError || error instanceof ImageError) throw error;
      throw new PdfError('bad-image');
    }
    // The result holds every picture at once.
    total += picture.bytes.length;
    if (total > MAX_WRITE_BYTES) throw new PdfError('too-large');
    const image = await embedPicture(doc, picture);
    const { size, rect } = layout(picture.natural, false, options);
    drawPicture(doc.addPage([size.width, size.height]), image, picture.orientation, rect);
  }
  return save(doc);
}
