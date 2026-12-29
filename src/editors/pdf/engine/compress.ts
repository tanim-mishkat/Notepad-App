import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream } from '@cantoo/pdf-lib';
import { readJpeg } from '../../image/engine/jpeg';
import { createSurface, release, toBlob, type Surface } from '../../image/engine/render';
import { displayedSize } from './geometry';
import { closeRaw, getPage, isEncrypted, openRaw } from './pdfjs';
import { breathe } from './queue';
import { renderSurface } from './render';
import { PdfError, readOnlyReason, type CompressOptions, type Size } from './types';
import { geometry, load, save } from './writer';

const name = PDFName.of;

/** The colour components of a plain 8-bit JPEG picture that can be rewritten; else nothing. */
function components({ dict }: PDFRawStream): number | undefined {
  if (dict.lookup(name('Subtype')) !== name('Image')) return;
  let filter = dict.lookup(name('Filter'));
  if (filter instanceof PDFArray && filter.size() === 1) filter = filter.lookup(0);
  if (filter !== name('DCTDecode')) return;
  const bits = dict.lookup(name('BitsPerComponent'));
  if (!(bits instanceof PDFNumber) || bits.asNumber() !== 8) return;
  // Each of these depends on the exact pixel values or on the stored size.
  const fixed = ['ImageMask', 'DecodeParms', 'Decode', 'Mask', 'Alternates', 'OPI', 'SMaskInData'];
  if (fixed.some((key) => dict.has(name(key)))) return;
  const soft = dict.lookup(name('SMask'));
  if (soft && (!(soft instanceof PDFRawStream) || soft.dict.has(name('Matte')))) return;
  const space = dict.lookup(name('ColorSpace'));
  if (space === name('DeviceRGB')) return 3;
  if (space === name('DeviceGray')) return 1;
  if (space instanceof PDFArray && space.lookup(0) === name('ICCBased')) {
    const profile = space.lookup(1);
    const count = profile instanceof PDFRawStream && profile.dict.lookup(name('N'));
    if (count instanceof PDFNumber && count.asNumber() === 3) return 3;
  }
}

/** Re-encodes one picture, no sharper than `cap` allows; nothing if that does not help. */
async function smaller(
  stream: PDFRawStream,
  count: number,
  cap: Size,
  quality: number,
): Promise<{ bytes: Uint8Array; size: Size } | undefined> {
  const jpeg = readJpeg(stream.contents);
  const width = stream.dict.lookup(name('Width'));
  const height = stream.dict.lookup(name('Height'));
  if (
    !jpeg ||
    jpeg.precision !== 8 ||
    jpeg.components !== count ||
    !(width instanceof PDFNumber && width.asNumber() === jpeg.width) ||
    !(height instanceof PDFNumber && height.asNumber() === jpeg.height)
  ) {
    return;
  }
  const long = Math.max(jpeg.width, jpeg.height);
  const short = Math.min(jpeg.width, jpeg.height);
  // As drawn covering the largest page; a picture drawn smaller stays sharper than asked.
  const scale = Math.min(1, Math.max(cap.width / long, cap.height / short));
  const size = {
    width: Math.max(1, Math.round(jpeg.width * scale)),
    height: Math.max(1, Math.round(jpeg.height * scale)),
  };
  let bitmap: ImageBitmap | undefined;
  let surface: Surface | undefined;
  try {
    // Without its EXIF, so the pixels are not turned, and without a profile of its own: the
    // colour space is the PDF's, and the numbers stay as they are.
    bitmap = await createImageBitmap(new Blob([jpeg.bytes], { type: 'image/jpeg' }), {
      colorSpaceConversion: 'none',
      ...(scale < 1 && {
        resizeWidth: size.width,
        resizeHeight: size.height,
        resizeQuality: 'high',
      }),
    });
    surface = createSurface(size);
    surface.ctx.drawImage(bitmap, 0, 0, size.width, size.height);
    const blob = await toBlob(surface.canvas, 'image/jpeg', quality);
    // Some browsers add a profile, which a PDF does not read.
    const bytes = readJpeg(new Uint8Array(await blob.arrayBuffer()))?.bytes;
    if (!bytes || bytes.length >= stream.contents.length) return;
    return { bytes, size };
  } catch {
    // A picture the browser cannot decode stays as it is.
  } finally {
    bitmap?.close();
    release(surface);
  }
}

async function recompress(pdf: Blob, quality: number, maxDpi: number, signal?: AbortSignal) {
  const doc = await load(pdf);
  const sizes = doc.getPages().map((page) => displayedSize(geometry(page)));
  const side = (pick: (...values: number[]) => number) =>
    (sizes.reduce((max, s) => Math.max(max, pick(s.width, s.height)), 0) / 72) * maxDpi;
  const cap = { width: side(Math.max), height: side(Math.min) };

  const objects = doc.context.enumerateIndirectObjects();
  // Masks must stay grey, so they are left alone.
  const masks = new Set<unknown>();
  for (const [, object] of objects) {
    const dict = object instanceof PDFRawStream ? object.dict : object;
    if (!(dict instanceof PDFDict)) continue;
    masks.add(dict.get(name('SMask'))).add(dict.get(name('Mask')));
  }
  for (const [ref, object] of objects) {
    if (!(object instanceof PDFRawStream) || masks.has(ref)) continue;
    const count = components(object);
    if (!count) continue;
    await breathe(signal);
    const result = await smaller(object, count, cap, quality);
    if (!result) continue;
    const dict = object.dict.clone(doc.context);
    dict.set(name('Width'), doc.context.obj(result.size.width));
    dict.set(name('Height'), doc.context.obj(result.size.height));
    dict.set(name('Filter'), name('DCTDecode'));
    // A canvas writes colour; equal channels look the same as grey.
    if (count === 1) dict.set(name('ColorSpace'), name('DeviceRGB'));
    doc.context.assign(ref, PDFRawStream.of(dict, result.bytes));
  }
  return save(doc);
}

/** Every page as one JPEG, at its displayed size. */
async function rasterize(pdf: Blob, quality: number, maxDpi: number, signal?: AbortSignal) {
  const tooLarge = readOnlyReason(pdf.size, false);
  if (tooLarge) throw new PdfError(tooLarge);
  // There is no password to give here, and rewriting is refused anyway.
  const source = await openRaw(pdf).catch((error) => {
    throw error.code === 'password' ? new PdfError('protected') : error;
  });
  try {
    const refused = readOnlyReason(pdf.size, await isEncrypted(source));
    if (refused) throw new PdfError(refused);
    const doc = await PDFDocument.create();
    for (let i = 0; i < source.numPages; i++) {
      await breathe(signal);
      const surface = await renderSurface(source, i, maxDpi, signal);
      let jpeg: Blob;
      try {
        jpeg = await toBlob(surface.canvas, 'image/jpeg', quality);
      } finally {
        release(surface);
      }
      const image = await doc.embedJpg(await jpeg.arrayBuffer());
      await image.embed();
      const page = await getPage(source, i);
      const { width, height } = page.getViewport({ scale: 1 });
      doc.addPage([width, height]).drawImage(image, { x: 0, y: 0, width, height });
    }
    return await save(doc);
  } finally {
    await closeRaw(source);
  }
}

export async function compress(
  pdf: Blob,
  { level, quality = 0.75, maxDpi = 150 }: CompressOptions,
  signal?: AbortSignal,
): Promise<{ blob: Blob; changed: boolean }> {
  if (!(quality >= 0 && quality <= 1) || !(maxDpi > 0)) throw new PdfError('invalid');
  const run = level === 'raster' ? rasterize : recompress;
  const blob = await run(pdf, quality, maxDpi, signal);
  return blob.size < pdf.size ? { blob, changed: true } : { blob: pdf, changed: false };
}
