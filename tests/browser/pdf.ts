// The PDF engine where the unit tests cannot go: pdf.js drawing pages, its worker and files,
// canvases, decoders.
import {
  degrees,
  PDFArray,
  PDFDocument,
  PDFName,
  PDFRawStream,
  PDFString,
  rgb,
  StandardFonts,
  TextAlignment,
} from '@cantoo/pdf-lib';
import { processImage } from '../../src/editors/image/engine';
import {
  applyMarks,
  assemble,
  compress,
  extractText,
  fillForm,
  imagesToPdf,
  info,
  open,
  pageToImage,
  readForm,
  resizePages,
  type Mark,
} from '../../src/editors/pdf/engine';
import { answered, controlsOn, type Values } from '../../src/editors/pdf/fill';
import {
  HIGHLIGHT_INKS,
  highlightOf,
  inkOf as strokeOf,
  markupReducer,
  moved,
  noMarks,
  pagePoint,
  PEN_INKS,
  shapeOf,
  toMarks,
} from '../../src/editors/pdf/markup';
import { canvasOf, distance, encode, oriented, perPixel, read, type Box, type RGB } from './images';

type Check = (ok: boolean, what: string) => void;
type Case = (check: Check, note: (text: string) => void) => Promise<void>;

export const started = { pdfWorkers: 0 };
const path = new URLSearchParams(location.search).get('path');

/**
 * Takes away what Safari 16.4 lacks, before pdf.js loads: its legacy build has to bring its
 * own, and the engine has to do without.
 */
export function asOldSafari() {
  const gone: [object, PropertyKey[]][] = [
    [Promise, ['withResolvers', 'try']],
    [URL, ['parse']],
    [AbortSignal, ['any']],
    [Math, ['sumPrecise']],
    [Set.prototype, ['union', 'intersection', 'difference', 'isSubsetOf']],
    [Uint8Array, ['fromBase64']],
    [Uint8Array.prototype, ['toBase64', 'toHex']],
    [ReadableStream.prototype, [Symbol.asyncIterator, 'values']],
  ];
  for (const [owner, keys] of gone) {
    for (const key of keys) delete (owner as Record<PropertyKey, unknown>)[key];
  }
}

const COLOURS: RGB[] = [
  [230, 25, 75],
  [60, 180, 75],
  [255, 225, 25],
  [0, 130, 200],
  [245, 130, 48],
  [145, 30, 180],
  [70, 240, 240],
  [240, 50, 230],
  [128, 128, 0],
  [0, 0, 128],
  [170, 110, 40],
  [128, 128, 128],
];

const ROTATIONS = [0, 90, 180, 270] as const;
const colour = ([r, g, b]: RGB) => rgb(r / 255, g / 255, b / 255);
const toBlob = (bytes: Uint8Array) =>
  new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' });

/** The visible box of the test pages: 150x200, away from the media box's corner. */
const BOX = { x: 30, y: 40, width: 150, height: 200 };

/** A page with a 3x4 grid of numbered colours filling its visible box. */
async function gridPdf(rotations: readonly number[]) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const rotation of rotations) {
    const page = doc.addPage([220, 300]);
    page.setCropBox(BOX.x, BOX.y, BOX.width, BOX.height);
    page.setRotation(degrees(rotation));
    COLOURS.forEach((fill, i) => {
      const x = BOX.x + (i % 3) * 50;
      const y = BOX.y + BOX.height - (Math.floor(i / 3) + 1) * 50;
      page.drawRectangle({ x, y, width: 50, height: 50, color: colour(fill) });
      page.drawText(String(i + 1), { x: x + 20, y: y + 20, size: 10, font });
    });
  }
  return toBlob(await doc.save());
}

/** An independent reference: where in the box, from its bottom left, a displayed point is. */
function inBox(rotation: number, x: number, y: number): [number, number] {
  const { width: w, height: h } = BOX;
  return (
    {
      0: [x, h - y],
      90: [y, x],
      180: [w - x, y],
      270: [w - y, h - x],
    } as Record<number, [number, number]>
  )[rotation];
}

/** The colour of the grid at a displayed point, clear of edges and labels. */
function gridAt(rotation: number, x: number, y: number): RGB | undefined {
  const [u, v] = inBox(rotation, x, y);
  const [a, b] = [u % 50, (BOX.height - v) % 50];
  if (a < 3 || a > 47 || b < 3 || b > 47 || (a > 14 && a < 36 && b > 14 && b < 36)) return;
  return COLOURS[Math.floor((BOX.height - v) / 50) * 3 + Math.floor(u / 50)];
}

async function draw(pdf: Blob, page = 0, scale = 1) {
  const doc = await open(pdf);
  const canvas = document.createElement('canvas');
  try {
    await doc.render(page, canvas, scale);
  } finally {
    doc.destroy();
  }
  const { width, height } = canvas;
  const { data } = canvas.getContext('2d')!.getImageData(0, 0, width, height);
  canvas.width = canvas.height = 0;
  return {
    width,
    height,
    data,
    at: (x: number, y: number) => {
      const i = (Math.floor(y) * width + Math.floor(x)) * 4;
      return data.subarray(i, i + 4);
    },
  };
}

type Picture = Awaited<ReturnType<typeof draw>>;

/** Mean and share of pixels that differ clearly. */
function difference(a: Picture, b: Picture) {
  let total = 0;
  let off = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    const d = distance(a.data.subarray(i, i + 3), b.data.subarray(i, i + 3));
    total += d;
    if (d > 40) off++;
  }
  const pixels = a.data.length / 4;
  return { mean: total / pixels, off: off / pixels };
}

function inked(picture: Picture, box: Box) {
  let count = 0;
  for (let y = box.y; y < box.y + box.height; y++) {
    for (let x = box.x; x < box.x + box.width; x++) {
      if (distance(picture.at(x, y), [255, 255, 255]) > 80) count++;
    }
  }
  return count;
}

/** A smooth picture with a few shapes, as a JPEG at full quality. */
async function photo(width: number, height: number) {
  const { canvas, ctx } = canvasOf(width, height);
  const gradient = ctx.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, '#123456');
  gradient.addColorStop(1, '#fedcba');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#c0392b';
  ctx.fillRect(width * 0.1, height * 0.1, width * 0.3, height * 0.2);
  // Fine grain, which is what makes a photo large.
  const image = ctx.getImageData(0, 0, width, height);
  let seed = 3;
  for (let i = 0; i < image.data.length; i += 4) {
    seed = (seed * 48271) % 2147483647;
    const grain = (seed % 17) - 8;
    image.data[i] += grain;
    image.data[i + 1] += grain;
    image.data[i + 2] += grain;
  }
  ctx.putImageData(image, 0, 0);
  return encode(canvas, 'image/jpeg');
}

/** A flat grey JPEG of one channel, written wastefully so that there is something to save. */
function greyJpeg(side: number) {
  const table = (id: number) => [id, ...new Array<number>(15).fill(0), 1, 0];
  const blocks = (side / 8) ** 2;
  return new Uint8Array([
    ...[0xff, 0xd8],
    ...[0xff, 0xdb, 0, 67, 0, ...new Array<number>(64).fill(1)],
    ...[0xff, 0xc0, 0, 11, 8, side >> 8, side & 255, side >> 8, side & 255, 1, 1, 0x11, 0],
    ...[0xff, 0xc4, 0, 38, ...table(0x00), ...table(0x10)],
    ...[0xff, 0xda, 0, 8, 1, 1, 0x00, 0, 63, 0],
    // Two 16-bit codes a block: no change in brightness, no detail.
    ...new Array<number>(blocks * 4).fill(0),
    ...[0xff, 0xd9],
  ]);
}

/** Red on the left half, blue on the right: tells whether a stamp is turned or mirrored. */
const stamp = () => perPixel(40, 20, (x) => (x < 20 ? [255, 0, 0] : [0, 0, 255]));

const near = (check: Check, got: ArrayLike<number>, want: RGB, what: string, tolerance = 12) =>
  check(distance(got, want) <= tolerance, `${what}: ${Array.from(got).join()} not ${want.join()}`);

/** The share of a picture that is not white. */
function inkOf({
  width,
  height,
  at,
}: Pick<Awaited<ReturnType<typeof read>>, 'width' | 'height' | 'at'>) {
  let ink = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = at(x, y);
      // Clear is as blank as white.
      if (a > 10 && (r < 245 || g < 245 || b < 245)) ink++;
    }
  }
  return ink / (width * height);
}

const outcome = (job: Promise<unknown>) =>
  Promise.race([
    job.then(
      () => 'done',
      // A DOMException has a numeric `code` of its own.
      (error: { name: string; code?: unknown }) =>
        typeof error.code === 'string' ? error.code : error.name,
    ),
    new Promise<string>((resolve) => setTimeout(() => resolve('stuck'), 20_000)),
  ]);

/** Content that leaves the graphics state other than it found it. */
function unbalanced(content: string): [string, string][] {
  const half = '0.5 0 0 0.5 0 0 cm';
  return [
    ['nothing wrong', content],
    ['open q', `q ${half}\n${content}`],
    ['cm then q', `0.5 0 0 0.5 30 30 cm q\n${content}`],
    ['two q', `q ${half} q 0.5 0 0 0.5 50 50 cm\n${content}`],
    ['extra Q', `Q ${half}\n${content}`],
    ['extra Q at the end', `${content}Q Q ${half}`],
    ['cm left over', `${half}\n${content}`],
    ['open clip', `q 0 0 5 5 re W n\n${content}`],
    ['open BT', `${content}BT /F1 10 Tf 1 0 0 1 90 90 Tm (x) Tj`],
  ];
}

/** A matrix profile with the primaries of Display P3 and a gamma of 2.2. */
function p3Profile() {
  const fixed = (n: number) => {
    const value = Math.round(n * 65536) >>> 0;
    return [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
  };
  const long = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
  const xyz = (...values: number[]) => [...ascii('XYZ '), 0, 0, 0, 0, ...values.flatMap(fixed)];
  const curve = [...ascii('curv'), 0, 0, 0, 0, ...long(1), 2, 0x33, 0, 0];
  const tags: [string, number[]][] = [
    ['wtpt', xyz(0.9642, 1, 0.8249)],
    ['rXYZ', xyz(0.51512, 0.2412, -0.00105)],
    ['gXYZ', xyz(0.29198, 0.69225, 0.04189)],
    ['bXYZ', xyz(0.1571, 0.06657, 0.78407)],
    ['rTRC', curve],
    ['gTRC', curve],
    ['bTRC', curve],
  ];
  let offset = 128 + 4 + tags.length * 12;
  const table = tags.flatMap(([name, data]) => {
    const entry = [...ascii(name), ...long(offset), ...long(data.length)];
    offset += data.length;
    return entry;
  });
  const header = [
    ...long(offset),
    ...long(0),
    ...long(0x02100000),
    ...ascii('mntrRGB XYZ '),
    ...new Array<number>(12).fill(0),
    ...ascii('acsp'),
    ...new Array<number>(28).fill(0),
    ...[0.9642, 1, 0.8249].flatMap(fixed),
  ];
  header.push(...new Array<number>(128 - header.length).fill(0));
  return new Uint8Array([...header, ...long(tags.length), ...table, ...tags.flatMap(([, d]) => d)]);
}

/** `png` with a colour profile: its numbers then mean other colours. */
async function withProfile(png: Blob, profile: Uint8Array<ArrayBuffer>) {
  const bytes = new Uint8Array(await png.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const packed = new Response(
    new Blob([profile]).stream().pipeThrough(new CompressionStream('deflate')),
  );
  const chunk = (type: string, data: number[]) => {
    const body = [...[...type].map((c) => c.charCodeAt(0)), ...data];
    let crc = 0xffffffff;
    for (const byte of body) {
      crc ^= byte;
      for (let k = 0; k < 8; k++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
    const long = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
    return new Uint8Array([...long(data.length), ...body, ...long((crc ^ 0xffffffff) >>> 0)]);
  };
  const iccp = [112, 51, 0, 0, ...new Uint8Array(await packed.arrayBuffer())];
  const parts: Uint8Array<ArrayBuffer>[] = [bytes.subarray(0, 8)];
  for (let at = 8; at < bytes.length; at += 12 + view.getUint32(at)) {
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    // These would speak against the profile.
    if (!['sRGB', 'gAMA', 'cHRM', 'iCCP'].includes(type)) {
      parts.push(bytes.subarray(at, at + 12 + view.getUint32(at)));
    }
    if (type === 'IHDR') parts.push(chunk('iCCP', iccp));
  }
  return new Blob(parts, { type: 'image/png' });
}

export const pdfCases: Record<string, Case> = {
  async 'pdf documents at once'(check) {
    const long = await open(await gridPdf(Array.from({ length: 14 }, () => 0)));
    const canvas = document.createElement('canvas');
    const drawn = (page: number) => outcome(long.render(page, canvas, 1));
    const short = await gridPdf([0]);
    const other = await open(short);
    const states = [await drawn(4)];
    await info(short);
    states.push(await drawn(13));
    const [picture, packed, text, mine] = await Promise.all([
      outcome(pageToImage(short, 0, { format: 'png', dpi: 72 })),
      outcome(compress(await gridPdf([0, 0, 0]), { level: 'raster' })),
      outcome(extractText(short)),
      drawn(9),
    ]);
    states.push(picture, packed, text, mine, await drawn(12), await outcome(long.links(11)));
    states.push(await outcome(long.text(10)), await outcome(other.render(0, canvas, 1)));
    check(
      states.every((state) => state === 'done'),
      states.join(),
    );
    other.destroy();
    long.destroy();
    canvas.width = canvas.height = 0;
  },

  // A hidden tab gets no animation frames. Pictures that are saved must not wait for one.
  async 'pdf pictures in a hidden tab'(check) {
    const pdf = await gridPdf([0, 90]);
    const doc = await open(pdf);
    const real = window.requestAnimationFrame;
    window.requestAnimationFrame = () => 0;
    try {
      const options = { format: 'jpeg', dpi: 150 } as const;
      const single = await outcome(pageToImage(pdf, 0, options));
      check(single === 'done', `pageToImage ${single}`);
      const fromHandle = await outcome(doc.image(1, options));
      check(fromHandle === 'done', `image() ${fromHandle}`);
      const packed = await outcome(compress(pdf, { level: 'raster' }));
      check(packed === 'done', `raster compress ${packed}`);
    } finally {
      window.requestAnimationFrame = real;
    }
    doc.destroy();
  },

  async 'pdf image of a page'(check) {
    const pdf = await gridPdf([0, 90]);
    const doc = await open(pdf);
    const blob = await doc.image(1, { format: 'png', dpi: 72 });
    const picture = await read(blob);
    check(blob.type === 'image/png', blob.type);
    check(picture.width === 200 && picture.height === 150, `${picture.width}x${picture.height}`);
    near(check, picture.at(10, 10), gridAt(90, 10, 10)!, 'corner');
    const controller = new AbortController();
    const aborted = outcome(doc.image(0, { format: 'jpeg', dpi: 72 }, controller.signal));
    controller.abort();
    check((await aborted) === 'AbortError', 'not aborted');
    const missing = await outcome(doc.image(2, { format: 'jpeg', dpi: 72 }));
    check(missing === 'invalid', missing);
    doc.destroy();
    const closed = await outcome(doc.image(0, { format: 'jpeg', dpi: 72 }));
    check(closed === 'unreadable', `after destroy ${closed}`);
    // A job that never ends would hold up every write behind it.
    const going = await open(pdf);
    const canvas = document.createElement('canvas');
    const jobs = [
      going.image(0, { format: 'png', dpi: 150 }),
      going.text(0),
      going.links(1),
      going.render(1, canvas, 1),
    ].map(outcome);
    going.destroy();
    const ends = await Promise.all(jobs);
    check(!ends.includes('stuck'), `destroyed while working: ${ends.join()}`);
  },

  async 'pdf marks, unbalanced content'(check) {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const cases = unbalanced('0.5 g 100 100 50 50 re f\n');
    for (const [i, [, content]] of cases.entries()) {
      const page = doc.addPage([200, 200]);
      page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.stream(content)));
      page.node.setFontDictionary(PDFName.of('F1'), font.ref);
      const field = doc.getForm().createTextField(`f${i}`);
      field.addToPage(page, {
        x: 20,
        y: 20,
        width: 100,
        height: 20,
        borderWidth: 0,
        backgroundColor: rgb(0, 0, 1),
      });
    }
    const pdf = toBlob(await doc.save());
    const marked = await applyMarks(
      pdf,
      cases.map((_, page): Mark => ({
        type: 'shape',
        page,
        shape: 'rect',
        x: 20,
        y: 30,
        width: 40,
        height: 20,
        stroke: '#00ff00',
        strokeWidth: 0,
        fill: '#00ff00',
      })),
    );
    const flattened = await fillForm(pdf, {}, { flatten: true });
    for (const [page, [name]] of cases.entries()) {
      const [before, after, flat] = [
        await draw(pdf, page),
        await draw(marked, page),
        await draw(flattened, page),
      ];
      near(check, after.at(40, 40), [0, 255, 0], `${name}: mark`);
      near(check, flat.at(70, 170), [0, 0, 255], `${name}: flattened field`);
      let changed = 0;
      for (let y = 0; y < 200; y++) {
        for (let x = 0; x < 200; x++) {
          if (x >= 19 && x <= 61 && y >= 29 && y <= 51) continue;
          if (distance(before.at(x, y), after.at(x, y)) > 40) changed++;
        }
      }
      check(changed === 0, `${name}: ${changed} pixels changed outside the mark`);
    }
  },

  async 'pdf marks over a filled field'(check) {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 200]);
    const field = doc.getForm().createTextField('name');
    field.addToPage(page, {
      x: 20,
      y: 100,
      width: 240,
      height: 50,
      backgroundColor: rgb(1, 1, 0.8),
    });
    const pdf = toBlob(await doc.save());
    const mark: Mark = {
      type: 'text',
      page: 0,
      x: 40,
      y: 60,
      text: 'SIGNED HERE',
      size: 30,
      color: '#ff0000',
    };
    const red = async (blob: Blob) => {
      const picture = await draw(blob);
      let count = 0;
      for (let y = 55; y < 95; y++) {
        for (let x = 40; x < 240; x++) {
          if (distance(picture.at(x, y), [255, 0, 0]) < 60) count++;
        }
      }
      return count;
    };
    const under = await red(await applyMarks(pdf, [mark]));
    const over = await red(await applyMarks(pdf, [mark], { flatten: true }));
    check(under === 0 && over > 300, `${under} red pixels without flattening, ${over} with`);
  },

  async 'pdf field, any script aligned'(check) {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 200]);
    const field = doc.getForm().createTextField('t');
    field.addToPage(page, { x: 20, y: 100, width: 260, height: 40, borderWidth: 0 });
    field.setAlignment(TextAlignment.Right);
    field.acroField.setDefaultAppearance('/Helv 18 Tf 1 0 0 rg');
    field.acroField.getWidgets()[0].setDefaultAppearance('/Helv 18 Tf 1 0 0 rg');
    const pdf = toBlob(await doc.save());
    const picture = await draw(await fillForm(pdf, { t: 'বাংলা' }, { flatten: true }));
    const red = (from: number, to: number) => {
      let count = 0;
      for (let y = 60; y < 100; y++) {
        for (let x = from; x < to; x++) {
          const [r, g, b] = picture.at(x, y);
          if (r > 180 && g < 120 && b < 120) count++;
        }
      }
      return count;
    };
    const [left, right] = [red(20, 150), red(150, 280)];
    check(left === 0 && right > 40, `${left} red pixels on the left, ${right} on the right`);
  },

  async 'pdf from a wide-gamut PNG'(check, note) {
    const { canvas, ctx } = canvasOf(40, 40);
    ctx.fillStyle = 'rgb(234, 51, 35)';
    ctx.fillRect(0, 0, 40, 40);
    const png = await withProfile(await encode(canvas, 'image/png'), p3Profile());
    // What this browser makes of the profile: P3's numbers for sRGB red, if it reads it.
    const want = Array.from((await read(png)).at(20, 20).slice(0, 3)) as unknown as RGB;
    note(`the browser shows ${want.join()}`);
    const picture = await draw(await imagesToPdf([png], { page: 'fit' }));
    near(check, picture.at(20, 20), want, 'colour in the PDF', 6);
  },

  async 'pdf from odd JPEGs'(check) {
    const good = new Uint8Array(await (await photo(64, 48)).arrayBuffer());
    const at = (marker: number) =>
      good.findIndex((byte, i) => byte === marker && good[i - 1] === 0xff);
    const after = 4 + ((good[4] << 8) | good[5]);
    const inputs = {
      'no end marker': new Blob([good.subarray(0, -2)]),
      'stray bytes': new Blob([good.subarray(0, after), new Uint8Array(2), good.subarray(after)]),
    };
    for (const [name, blob] of Object.entries(inputs)) {
      const made = await imagesToPdf([blob], { page: 'fit' }).catch(
        (error: Error & { code?: string }) => error.code ?? error.message,
      );
      // Refused, as WebKit does the unfinished one, or shown: it may leave the last block white.
      if (typeof made === 'string') check(made === 'bad-image', `${name}: ${made}`);
      else check(inkOf(await draw(made)) > 0.6, `${name}: blank`);
    }
    // Lossless and arithmetic coding: some browsers turn these into a blank picture, so
    // neither engine asks them.
    for (const marker of [0xc3, 0xc9]) {
      const bytes = good.slice();
      bytes[at(0xc0)] = marker;
      const coded = new Blob([bytes]);
      const name = `frame ${marker.toString(16)}`;
      const inPdf = await outcome(imagesToPdf([coded], { page: 'fit' }));
      check(inPdf === 'bad-image', `${name} into a PDF: ${inPdf}`);
      const converted = await outcome(processImage(coded, {}, { format: 'png' }));
      check(converted === 'unreadable', `${name} converted: ${converted}`);
    }
  },

  // What the browser cannot show in full it may show in part, or refuse; never as a blank.
  async 'pdf from cut-off JPEGs'(check, note) {
    // A picture that really is clear all over is no error.
    const { canvas } = canvasOf(30, 20);
    const clear = await encode(canvas, 'image/png');
    const kept = await outcome(processImage(clear, {}, { format: 'png' }));
    check(kept === 'done', `a clear PNG: ${kept}`);
    const whole = await photo(1600, 1200);
    const cuts = {
      '1 byte short': whole.size - 1,
      '2 bytes short': whole.size - 2,
      '100 bytes short': whole.size - 100,
      'a fifth short': Math.round(whole.size * 0.8),
      half: Math.round(whole.size / 2),
    };
    const results: string[] = [];
    for (const [name, length] of Object.entries(cuts)) {
      const cut = whole.slice(0, length, 'image/jpeg');
      // Cut in half, about half of the picture is left to see.
      const least = length > whole.size * 0.7 ? 0.6 : 0.25;
      const engines = {
        convert: async () =>
          read((await processImage(cut, {}, { format: 'png' })).blob).then(inkOf),
        'to PDF': async () => inkOf(await draw(await imagesToPdf([cut], { page: 'fit' }), 0, 0.25)),
      };
      for (const [engine, run] of Object.entries(engines)) {
        const ink = await run().catch((error: Error & { code?: string }) => error.code ?? '?');
        results.push(`${name}, ${engine}: ${typeof ink === 'number' ? ink.toFixed(2) : ink}`);
        const fine =
          typeof ink === 'number' ? ink > least : ink === 'unreadable' || ink === 'bad-image';
        check(fine, results.at(-1)!);
      }
    }
    note(results.join('; '));
  },

  async 'pdf with a page listed twice'(check) {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (const text of ['one', 'two']) {
      doc.addPage([200, 200]).drawText(text, { x: 40, y: 100, size: 40, font });
    }
    const kids = doc.catalog.Pages().lookup(PDFName.of('Kids'), PDFArray);
    kids.push(kids.get(0));
    doc.catalog.Pages().set(PDFName.of('Count'), doc.context.obj(3));
    const pdf = toBlob(await doc.save());
    const out = await resizePages(pdf, { width: 400, height: 400 });
    const pages = (await info(out)).pages.length;
    check(pages === 3, `${pages} pages`);
    const [first, third] = [await draw(out, 0), await draw(out, 2)];
    check(inkOf(first) > 0.01, 'the first page is blank');
    check(difference(first, third).off === 0, 'the two showings differ');
  },

  async 'pdf compress, soft masks'(check) {
    const doc = await PDFDocument.create();
    const { context } = doc;
    const jpeg = new Uint8Array(await (await photo(1200, 1600)).arrayBuffer());
    const picture = (mask: object) => {
      const soft = context.register(
        context.stream(greyJpeg(512), {
          Type: 'XObject',
          Subtype: 'Image',
          Width: 512,
          Height: 512,
          BitsPerComponent: 8,
          ColorSpace: 'DeviceGray',
          Filter: 'DCTDecode',
          ...mask,
        }),
      );
      return context.register(
        context.stream(jpeg, {
          Type: 'XObject',
          Subtype: 'Image',
          Width: 1200,
          Height: 1600,
          BitsPerComponent: 8,
          ColorSpace: 'DeviceRGB',
          Filter: 'DCTDecode',
          SMask: soft,
        }),
      );
    };
    const page = doc.addPage([300, 400]);
    page.node.setXObject(PDFName.of('Plain'), picture({}));
    page.node.setXObject(PDFName.of('Matted'), picture({ Matte: [0, 0, 0] }));
    const pdf = toBlob(await doc.save());
    const { blob, changed } = await compress(pdf, { level: 'images', maxDpi: 96 });
    check(changed, 'nothing was compressed');
    const images = async (file: Blob) => {
      const loaded = await PDFDocument.load(await file.arrayBuffer());
      const objects = loaded.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'));
      return ['Plain', 'Matted'].map((name) => {
        const image = (objects as unknown as { lookup(key: PDFName): PDFRawStream }).lookup(
          PDFName.of(name),
        );
        const mask = image.dict.lookup(PDFName.of('SMask')) as PDFRawStream | undefined;
        return { image, mask };
      });
    };
    const [before, after] = [await images(pdf), await images(blob)];
    const same = (a?: PDFRawStream, b?: PDFRawStream) =>
      !!a && !!b && a.contents.join() === b.contents.join();
    check(!same(before[0].image, after[0].image), 'the masked picture was not recompressed');
    check(!!after[0].mask, 'the mask was dropped');
    check(same(before[0].mask, after[0].mask), 'the mask was rewritten');
    check(
      String(after[0].mask?.dict.get(PDFName.of('ColorSpace'))) === '/DeviceGray',
      'the mask is no longer grey',
    );
    check(same(before[1].image, after[1].image), 'a picture with a matte was rewritten');
    check(same(before[1].mask, after[1].mask), 'its mask was rewritten');
  },

  async 'pdf assemble, and encrypted'(check) {
    const doc = await PDFDocument.create();
    const [first] = [doc.addPage([200, 300]), doc.addPage([200, 300])];
    const link = {
      Type: 'Annot',
      Subtype: 'Link',
      Rect: [10, 10, 60, 30],
      A: { Type: 'Action', S: 'URI', URI: PDFString.of('https://example.com/') },
    };
    first.node.addAnnot(doc.context.register(doc.context.obj(link)));
    doc
      .getForm()
      .createTextField('name')
      .addToPage(first, { x: 20, y: 100, width: 80, height: 20 });
    const pdf = toBlob(await doc.save());
    const out = await assemble(
      [pdf],
      [1, 0].map((page) => ({ source: 0, page })),
    );
    const shown = await open(out);
    const links = await shown.links(1);
    shown.destroy();
    check(links[0]?.url === 'https://example.com/', `links ${JSON.stringify(links)}`);
    const fields = await readForm(out);
    check(fields[0]?.name === 'name' && fields[0].page === 1, `fields ${JSON.stringify(fields)}`);
    const locked = await PDFDocument.load(await pdf.arrayBuffer());
    await locked.encrypt({ ownerPassword: 'owner', permissions: {} });
    const secret = toBlob(await locked.save());
    check((await info(secret)).readOnly === 'protected', 'not read only');
    const state = await outcome(assemble([secret], [{ source: 0, page: 0 }]));
    check(state === 'protected', `encrypted: ${state}`);
  },

  async 'pdf right to left, printed'(check, note) {
    const print = (window as { printedPdf?: () => Promise<number[]> }).printedPdf;
    if (!print) return;
    const pdf = toBlob(new Uint8Array(await print()));
    // The font gives its own form of heh for the usual one.
    const text = (await extractText(pdf)).join('\n').replace(/\u06BE/g, '\u0647');
    const phrases = [
      'He wrote ירושלים היא עיר here',
      'Excel و Word',
      'في القاهرة',
      'מזג האוויר נעים היום',
      'The word قلم means pen',
      'في الأعوام 2019-2020 راجع https://example.com/a-b الآن.',
      'ביקרתי ב New York אתמול (בקיץ).',
      '(שלום עולם)',
    ];
    const missing = phrases.filter((phrase) => !text.includes(phrase));
    check(missing.length === 0, `not read as written: ${missing.join(' | ')}`);
    if (missing.length) note(JSON.stringify(text));
  },

  // A file from a writer other than the one used here. Only where the browser can print.
  async 'pdf printed by the browser'(check) {
    const print = (window as { printedPdf?: () => Promise<number[]> }).printedPdf;
    if (!print) return;
    const pdf = toBlob(new Uint8Array(await print()));
    const pages = (await info(pdf)).pages.length;
    check(pages === 2, `${pages} pages`);
    check((await extractText(pdf))[1].includes('office'), 'the second page was not read');
    const order = [1, 0].map((page) => ({ source: 0, page }));
    const out = await assemble([pdf], order);
    const [before, after] = [await draw(pdf, 1), await draw(out, 0)];
    check(difference(before, after).off === 0, 'the page looks different once moved');
    const doc = await open(out);
    const links = await doc.links(1);
    doc.destroy();
    check(links[0]?.url === 'https://example.com/', `links ${JSON.stringify(links)}`);
  },

  async 'pdf render, turned'(check, note) {
    const pdf = await gridPdf(ROTATIONS);
    const workers = started.pdfWorkers;
    for (const [page, rotation] of ROTATIONS.entries()) {
      for (const scale of [1, 2]) {
        const picture = await draw(pdf, page, scale);
        const shown = rotation % 180 ? [200, 150] : [150, 200];
        check(
          picture.width === shown[0] * scale && picture.height === shown[1] * scale,
          `${rotation}: ${picture.width}x${picture.height}`,
        );
        let wrong = 0;
        let judged = 0;
        for (let y = 0; y < picture.height; y++) {
          for (let x = 0; x < picture.width; x++) {
            const want = gridAt(rotation, (x + 0.5) / scale, (y + 0.5) / scale);
            if (!want) continue;
            judged++;
            if (distance(picture.at(x, y), want) > 8) wrong++;
          }
        }
        check(judged > 1000 && !wrong, `${rotation} at ${scale}: ${wrong} of ${judged} wrong`);
      }
    }
    // Without a worker pdf.js imports it here instead, which leaves this behind.
    const onThisThread = 'pdfjsWorker' in window;
    if (path === 'worker') {
      check(started.pdfWorkers > workers && !onThisThread, 'pdf.js did not parse in its worker');
    } else {
      check(onThisThread, 'pdf.js did not fall back to this thread');
    }
    note(path === 'worker' ? 'parsed in the pdf.js worker' : 'parsed on this thread');
  },

  async 'pdf links'(check) {
    const doc = await PDFDocument.create();
    const [page, last] = [doc.addPage([200, 300]), doc.addPage([200, 300])];
    page.setRotation(degrees(90));
    for (const what of [
      { A: { S: 'URI', URI: PDFString.of('https://example.com/') } },
      { Dest: [last.ref, PDFName.of('Fit')] },
    ]) {
      const link = { Type: 'Annot', Subtype: 'Link', Rect: [30, 40, 90, 60], ...what };
      page.node.addAnnot(doc.context.register(doc.context.obj(link)));
    }
    const pdf = await open(new Blob([(await doc.save()) as Uint8Array<ArrayBuffer>]));
    const found = await pdf.links(0);
    pdf.destroy();
    const rect = { x: 40, y: 30, width: 20, height: 60 };
    const want = [
      { rect, url: 'https://example.com/' },
      { rect, page: 1 },
    ];
    check(JSON.stringify(found) === JSON.stringify(want), JSON.stringify(found));
  },

  async 'pdf page to image'(check) {
    const pdf = await gridPdf([90]);
    for (const [format, dpi] of [
      ['png', 72],
      ['jpeg', 144],
      ['png', 100],
    ] as const) {
      const blob = await pageToImage(pdf, 0, { format, dpi });
      const image = await read(blob);
      const want = [Math.round((200 * dpi) / 72), Math.round((150 * dpi) / 72)];
      check(
        blob.type === `image/${format}` &&
          Math.abs(image.width - want[0]) <= 1 &&
          Math.abs(image.height - want[1]) <= 1,
        `${format} at ${dpi}: ${blob.type} ${image.width}x${image.height}, want ${want.join('x')}`,
      );
    }
    // A strip longer than any canvas is drawn smaller.
    const doc = await PDFDocument.create();
    doc.addPage([20, 14400]);
    const long = await read(
      await pageToImage(toBlob(await doc.save()), 0, { format: 'png', dpi: 300 }),
    );
    check(long.height === 32767, `long page: ${long.width}x${long.height}`);
  },

  async 'pdf marks, turned'(check) {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (const rotation of ROTATIONS) {
      const page = doc.addPage([400, 400]);
      page.setCropBox(50, 60, 300, 300);
      page.setRotation(degrees(rotation));
      page.drawRectangle({ x: 50, y: 60, width: 300, height: 300, color: rgb(1, 1, 1) });
      page.drawText('HHHH', { x: 200, y: 210, size: 30, font });
    }
    const pdf = toBlob(await doc.save());
    const before = await Promise.all(ROTATIONS.map((_, i) => draw(pdf, i)));
    const image = await stamp();
    const marks: Mark[] = before.flatMap((picture, page): Mark[] => {
      // The text, wherever this rotation shows it.
      let box = { left: 300, top: 300, right: 0, bottom: 0 };
      for (let y = 0; y < picture.height; y++) {
        for (let x = 0; x < picture.width; x++) {
          if (picture.at(x, y)[0] > 100) continue;
          box = {
            left: Math.min(box.left, x),
            top: Math.min(box.top, y),
            right: Math.max(box.right, x + 1),
            bottom: Math.max(box.bottom, y + 1),
          };
        }
      }
      return [
        {
          type: 'highlight',
          page,
          rects: [
            { x: box.left, y: box.top, width: box.right - box.left, height: box.bottom - box.top },
          ],
          color: '#ffff00',
        },
        {
          type: 'shape',
          page,
          shape: 'rect',
          x: 20,
          y: 30,
          width: 40,
          height: 20,
          stroke: '#00ff00',
          strokeWidth: 0,
          fill: '#00ff00',
        },
        {
          type: 'shape',
          page,
          shape: 'arrow',
          x: 20,
          y: 280,
          width: 100,
          height: 0,
          stroke: '#ff00ff',
          strokeWidth: 4,
        },
        {
          type: 'ink',
          page,
          points: [
            [
              [250, 20],
              [280, 20],
            ],
          ],
          width: 10,
          color: '#000000',
          opacity: 0.5,
        },
        { type: 'image', page, x: 20, y: 80, width: 80, height: 40, image },
        { type: 'text', page, x: 140, y: 250, text: 'Mark', size: 30, color: '#0000ff' },
      ];
    });
    const out = await applyMarks(pdf, marks);
    for (const [page, rotation] of ROTATIONS.entries()) {
      const picture = await draw(out, page);
      const at = (label: string, x: number, y: number, want: RGB) =>
        near(check, picture.at(x, y), want, `${rotation} ${label}`);
      at('rect', 40, 40, [0, 255, 0]);
      at('beside the rect', 70, 40, [255, 255, 255]);
      at('arrow', 70, 280, [255, 0, 255]);
      at('arrow head', 116, 278, [255, 0, 255]);
      at('faint ink', 265, 20, [128, 128, 128]);
      at('stamp left', 40, 100, [255, 0, 0]);
      at('stamp right', 80, 100, [0, 0, 255]);
      check(
        inked(picture, { x: 140, y: 250, width: 90, height: 40 }) > 150,
        `${rotation}: no text`,
      );
      // Multiply turns the paper yellow and leaves the black text black.
      const mark = marks.find((m) => m.type === 'highlight' && m.page === page) as Extract<
        Mark,
        { type: 'highlight' }
      >;
      const [{ x, y, width, height }] = mark.rects;
      let yellow = 0;
      let black = 0;
      for (let j = y; j < y + height; j++) {
        for (let i = x; i < x + width; i++) {
          if (distance(picture.at(i, j), [255, 255, 0]) <= 12) yellow++;
          if (distance(picture.at(i, j), [0, 0, 0]) <= 12) black++;
        }
      }
      check(yellow > 200 && black > 200, `${rotation} highlight: ${yellow} yellow, ${black} black`);
    }
  },

  // Boxes for missing glyphs look the same for every word, so two words must not.
  async 'pdf marks, any script'(check) {
    const doc = await PDFDocument.create();
    doc.addPage([400, 400]);
    const pdf = toBlob(await doc.save());
    const scripts = {
      Arabic: ['مرحبا', 'كتابي'],
      Bengali: ['বাংলা', 'আমারই'],
      CJK: ['中文测试', '日本語話'],
      emoji: ['😀🎉🚀', '🌵🍕🐍'],
    };
    for (const [script, words] of Object.entries(scripts)) {
      const marks = words.map((text, i): Mark => ({
        type: 'text',
        page: 0,
        x: 20,
        y: 40 + i * 100,
        text,
        size: 36,
        color: '#000000',
      }));
      const picture = await draw(await applyMarks(pdf, marks));
      const crop = (y: number) => {
        const pixels: number[] = [];
        for (let j = y; j < y + 70; j++) {
          for (let i = 0; i < 400; i++) pixels.push(picture.at(i, j)[0] < 128 ? 1 : 0);
        }
        return pixels;
      };
      const [a, b] = [crop(30), crop(130)];
      const ink = a.reduce((sum, v) => sum + v, 0);
      const differing = a.reduce((sum, v, i) => sum + (v ^ b[i]), 0);
      check(ink > 60, `${script}: only ${ink} pixels drawn`);
      check(differing > 60, `${script}: both words look alike, as boxes would`);
      // Text drawn as a picture must not cover the page behind it.
      near(check, picture.at(390, 70), [255, 255, 255], `${script} ground`);
    }
  },

  async 'pdf form appearances'(check) {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 200]);
    const form = doc.getForm();
    form.createTextField('latin').addToPage(page, { x: 20, y: 130, width: 200, height: 30 });
    form.createTextField('other').addToPage(page, { x: 20, y: 60, width: 200, height: 30 });
    const pdf = toBlob(await doc.save());
    const values = { latin: 'Hello there', other: 'বাংলা 中文' };
    for (const flatten of [false, true]) {
      const out = await fillForm(pdf, values, { flatten });
      const picture = await draw(out);
      const box = (y: number) => inked(picture, { x: 24, y: y + 4, width: 180, height: 22 });
      check(box(40) > 60, `latin, flatten ${flatten}: ${box(40)} pixels`);
      check(box(110) > 60, `non-Latin, flatten ${flatten}: ${box(110)} pixels`);
      if (!flatten) {
        const read = await readForm(out);
        check(read[1].value === values.other, `value ${String(read[1].value)}`);
      }
    }
  },

  async 'pdf from pictures'(check) {
    // EXIF turns every way, on a page of the upright size.
    const rectangles = [
      { x: 0, y: 0, width: 60, height: 80, fill: 'red' },
      { x: 60, y: 0, width: 60, height: 80, fill: 'lime' },
      { x: 0, y: 80, width: 60, height: 80, fill: 'blue' },
    ];
    const size = { width: 120, height: 160 };
    const jpegs = await Promise.all(
      [1, 2, 3, 4, 5, 6, 7, 8].map((n) => oriented(size, n, 'white', rectangles)),
    );
    const pdf = await imagesToPdf(jpegs, { page: 'fit' });
    const text = await pdf.text();
    check(!text.includes('SECRETMAKE') && !text.includes('Exif'), 'EXIF was kept');
    // Embedded as they were: the output is no smaller than their picture data.
    const given = jpegs.reduce((total, jpeg) => total + jpeg.size, 0);
    check(pdf.size > given * 0.7, `re-encoded? ${pdf.size} of ${given}`);
    for (let i = 0; i < 8; i++) {
      const picture = await draw(pdf, i);
      const label = `orientation ${i + 1}`;
      check(
        picture.width === 120 && picture.height === 160,
        `${label}: ${picture.width}x${picture.height}`,
      );
      near(check, picture.at(30, 40), [255, 0, 0], label, 30);
      near(check, picture.at(90, 40), [0, 255, 0], label, 30);
      near(check, picture.at(30, 120), [0, 0, 255], label, 30);
      near(check, picture.at(90, 120), [255, 255, 255], label, 30);
    }

    // Other formats go through the image engine; transparency stays.
    const half = await perPixel(40, 20, (x) => [255, 0, 0, x < 20 ? 255 : 0]);
    const { canvas, ctx } = canvasOf(40, 20);
    ctx.fillStyle = 'blue';
    ctx.fillRect(0, 0, 40, 20);
    const webp = await encode(canvas, 'image/webp');
    const svg = new Blob([
      '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="20" height="20" fill="lime"/></svg>',
    ]);
    const mixed = await imagesToPdf([half, webp, svg], { page: 'fit' });
    const pages = (await info(mixed)).pages.map((p) => `${p.width}x${p.height}`);
    check(pages.join() === '40x20,40x20,40x20', `pages ${pages.join()}`);
    for (const [page, left, right] of [
      [0, [255, 0, 0], [255, 255, 255]],
      [1, [0, 0, 255], [0, 0, 255]],
      [2, [0, 255, 0], [255, 255, 255]],
    ] as [number, RGB, RGB][]) {
      const picture = await draw(mixed, page);
      near(check, picture.at(10, 10), left, `picture ${page} left`, 20);
      near(check, picture.at(30, 10), right, `picture ${page} right`, 20);
    }
    const stored = await PDFDocument.load(await mixed.arrayBuffer());
    const filters = stored.context
      .enumerateIndirectObjects()
      .map(([, object]) => String(object))
      .filter((s) => s.includes('/Subtype /Image') && s.includes('/DCTDecode'));
    check(filters.length === 1, `${filters.length} JPEGs: the opaque WebP alone should be one`);

    // A large photo is brought down to print resolution on paper.
    const large = await imagesToPdf([await photo(3600, 4800)], { page: 'a4' });
    const embedded = (await PDFDocument.load(await large.arrayBuffer())).context
      .enumerateIndirectObjects()
      .map(([, object]) => String(object))
      .find((s) => s.includes('/Subtype /Image'))!;
    const width = Number(/\/Width (\d+)/.exec(embedded)![1]);
    check(width >= 2400 && width <= 2700, `embedded ${width} wide`);
  },

  async 'pdf compress, images'(check, note) {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const large = await doc.embedJpg(await (await photo(2000, 2600)).arrayBuffer());
    // Carries an EXIF turn, which a viewer ignores; so must the rewrite.
    const turned = await doc.embedJpg(
      await (
        await oriented({ width: 1200, height: 1600 }, 6, 'white', [
          { x: 0, y: 0, width: 600, height: 800, fill: 'red' },
        ])
      ).arrayBuffer(),
    );
    const soft = await doc.embedPng(
      await (await perPixel(64, 64, (x) => [0, 128, 0, x * 4])).arrayBuffer(),
    );
    const grey = doc.context.register(
      doc.context.stream(greyJpeg(512), {
        Type: 'XObject',
        Subtype: 'Image',
        Width: 512,
        Height: 512,
        BitsPerComponent: 8,
        ColorSpace: 'DeviceGray',
        Filter: 'DCTDecode',
      }),
    );
    const page = doc.addPage([300, 400]);
    page.drawImage(large, { x: 0, y: 0, width: 300, height: 390 });
    page.drawImage(turned, { x: 20, y: 20, width: 100, height: 75 });
    page.drawImage(soft, { x: 180, y: 20, width: 80, height: 80 });
    const name = page.node.newXObject('Grey', grey);
    const { pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject } =
      await import('@cantoo/pdf-lib');
    page.pushOperators(
      pushGraphicsState(),
      concatTransformationMatrix(60, 0, 0, 60, 20, 300),
      drawObject(name),
      popGraphicsState(),
    );
    page.drawText('Text stays text', { x: 100, y: 360, size: 14, font });
    const pdf = toBlob(await doc.save());

    const { blob, changed } = await compress(pdf, { level: 'images', maxDpi: 150 });
    check(changed && blob.size < pdf.size / 3, `${pdf.size} to ${blob.size}, changed ${changed}`);
    note(`compress images: ${pdf.size} to ${blob.size} bytes`);
    const [before, after] = [await draw(pdf, 0, 2), await draw(blob, 0, 2)];
    const { mean, off } = difference(before, after);
    note(`rendered difference: mean ${mean.toFixed(2)}, clearly off ${(off * 100).toFixed(2)}%`);
    check(mean < 6 && off < 0.01, `renders differently: mean ${mean}, off ${off}`);
    check((await extractText(blob))[0].includes('Text stays text'), 'the text was lost');
    const images = (await PDFDocument.load(await blob.arrayBuffer())).context
      .enumerateIndirectObjects()
      .map(([, object]) => String(object))
      .filter((s) => s.includes('/Subtype /Image'));
    check(
      images.filter((s) => s.includes('/DeviceGray') && s.includes('/DCTDecode')).length === 0,
      'the grey picture was not rewritten',
    );
  },

  async 'pdf compress, raster'(check, note) {
    const doc = await PDFDocument.create();
    const scan = await doc.embedPng(
      await (await perPixel(1200, 1600, (x, y) => [(x * y) % 251, x % 256, y % 256])).arrayBuffer(),
    );
    doc.addPage([300, 400]).drawImage(scan, { x: 0, y: 0, width: 300, height: 400 });
    const wide = doc.addPage([300, 400]);
    wide.setRotation(degrees(90));
    wide.drawRectangle({ x: 0, y: 0, width: 150, height: 400, color: rgb(1, 0, 0) });
    const pdf = toBlob(await doc.save());
    const { blob, changed } = await compress(pdf, { level: 'raster', maxDpi: 96 });
    check(changed && blob.size < pdf.size, `${pdf.size} to ${blob.size}`);
    note(`compress raster: ${pdf.size} to ${blob.size} bytes`);
    const pages = (await info(blob)).pages.map((p) => `${p.width}x${p.height}@${p.rotation}`);
    check(pages.join() === '300x400@0,400x300@0', `pages ${pages.join()}`);
    const turned = await draw(blob, 1);
    near(check, turned.at(200, 75), [255, 0, 0], 'turned page top', 16);
    near(check, turned.at(200, 225), [255, 255, 255], 'turned page bottom', 16);
    const again = await compress(blob, { level: 'raster', maxDpi: 300, quality: 1 });
    check(!again.changed && again.blob === blob, 'a larger result was not refused');
  },

  async 'pdf render, superseded'(check) {
    const doc = await open(await gridPdf([0]));
    const canvas = document.createElement('canvas');
    const outcome = (job: Promise<void>) =>
      job.then(
        () => 'done',
        (error: Error) => error.name,
      );
    const [first, second] = await Promise.all([
      outcome(doc.render(0, canvas, 1)),
      outcome(doc.render(0, canvas, 2)),
    ]);
    check(first === 'AbortError' && second === 'done', `${first}, ${second}`);
    check(canvas.width === 300, `width ${canvas.width}`);
    const controller = new AbortController();
    const aborted = outcome(doc.render(0, canvas, 3, controller.signal));
    controller.abort();
    check((await aborted) === 'AbortError', 'not aborted');
    doc.destroy();
    canvas.width = canvas.height = 0;
  },

  // A Japanese font that is not embedded: reading it needs character maps fetched from the app.
  async 'pdf character maps'(check) {
    const doc = await PDFDocument.create();
    const { context } = doc;
    const page = doc.addPage([300, 400]);
    const descriptor = context.obj({
      Type: 'FontDescriptor',
      FontName: 'HeiseiKakuGo-W5',
      Flags: 4,
      FontBBox: [0, -120, 1000, 880],
      ItalicAngle: 0,
      Ascent: 880,
      Descent: -120,
      CapHeight: 700,
      StemV: 80,
    });
    const cid = context.obj({
      Type: 'Font',
      Subtype: 'CIDFontType0',
      BaseFont: 'HeiseiKakuGo-W5',
      CIDSystemInfo: {
        Registry: PDFString.of('Adobe'),
        Ordering: PDFString.of('Japan1'),
        Supplement: 2,
      },
      FontDescriptor: context.register(descriptor),
    });
    const font = context.register(
      context.obj({
        Type: 'Font',
        Subtype: 'Type0',
        BaseFont: 'HeiseiKakuGo-W5',
        Encoding: 'UniJIS-UCS2-H',
        DescendantFonts: [context.register(cid)],
      }),
    );
    page.node.setFontDictionary(PDFName.of('J'), font);
    const content = context.stream('BT /J 24 Tf 20 300 Td <65E5672C8A9E> Tj ET');
    page.node.addContentStream(context.register(content));
    const pdf = toBlob(await doc.save());
    const [text] = await extractText(pdf);
    check(text === '日本語', `read ${text}`);
    check(inked(await draw(pdf), { x: 20, y: 74, width: 80, height: 30 }) > 80, 'not drawn');
  },

  // What the screen makes of a finger on a zoomed, scrolled page is what the file is given.
  async 'pdf marks, as the screen places them'(check) {
    const doc = await PDFDocument.create();
    doc.addPage([300, 400]);
    doc.addPage([500, 260]).setRotation(degrees(90));
    const pdf = toBlob(await doc.save());
    const { pages } = await info(pdf);
    const sizes = pages.map(({ width, height }) => `${width}x${height}`).join();
    check(sizes === '300x400,260x500', `shown as ${sizes}`);

    const [black, red, blue] = PEN_INKS.map((ink) => ink.value);
    let state = noMarks;
    const add = (mark: Mark) => (state = markupReducer(state, { type: 'add', mark }));
    for (const [page, size] of pages.entries()) {
      // Where the page is on the screen, and how many pixels a point is there.
      const [scale, box] = [1.7 + page, { left: 37 - 400 * page, top: -212 }];
      const on = (x: number, y: number) =>
        pagePoint(box.left + x * scale, box.top + y * scale, box, scale, size);
      add(strokeOf(page, [on(40, 300), on(140, 300)], { color: red!, width: 8 }));
      add(shapeOf(page, 'rect', on(150, 100), on(230, 180), { color: blue!, width: 8 }));
      add(highlightOf(page, on(40, 40), on(120, 70), HIGHLIGHT_INKS[0]!.value));
      const [x, y] = on(60, 200);
      add({ type: 'text', page, x, y, text: 'Seen', size: 24, color: black! });
    }
    // The first line is dragged down; a step taken back and put back changes nothing.
    const line = state.marks[0]!;
    state = markupReducer(state, { type: 'change', id: line.id, mark: moved(line, 0, 40) });
    state = markupReducer(markupReducer(state, { type: 'undo' }), { type: 'redo' });

    const out = await applyMarks(pdf, toMarks(state.marks));
    for (const page of pages.keys()) {
      const picture = await draw(out, page);
      const at = (label: string, x: number, y: number, want: RGB) =>
        near(check, picture.at(x, y), want, `page ${page + 1} ${label}`);
      at('line', 90, page === 0 ? 340 : 300, [217, 45, 32]);
      at('where the line was', 90, page === 0 ? 300 : 340, [255, 255, 255]);
      at('box edge', 150, 140, [26, 86, 219]);
      at('inside the box', 190, 140, [255, 255, 255]);
      at('highlight', 80, 55, [255, 232, 102]);
      at('beside the highlight', 130, 55, [255, 255, 255]);
      const text = inked(picture, { x: 60, y: 200, width: 70, height: 28 });
      check(text > 100, `page ${page + 1}: text ${text} pixels`);
    }
  },

  // The answers the screen keeps are the ones the saved form gives back.
  async 'pdf form, as the screen answers it'(check) {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 300]);
    const form = doc.getForm();
    const name = form.createTextField('name');
    name.setMaxLength(8);
    name.addToPage(page, { x: 20, y: 250, width: 200, height: 24 });
    form.createCheckBox('agree').addToPage(page, { x: 20, y: 210, width: 16, height: 16 });
    const via = form.createRadioGroup('via');
    via.addOptionToPage('mail', page, { x: 20, y: 170, width: 16, height: 16 });
    via.addOptionToPage('post', page, { x: 60, y: 170, width: 16, height: 16 });
    via.select('mail');
    const country = form.createDropdown('country');
    country.addOptions(['Canada', 'Chile']);
    country.select('Canada');
    country.addToPage(page, { x: 20, y: 130, width: 120, height: 20 });
    const langs = form.createOptionList('langs');
    langs.addOptions(['bn', 'en', 'fr']);
    langs.enableMultiselect();
    langs.addToPage(page, { x: 20, y: 40, width: 120, height: 60 });
    const pdf = toBlob(await doc.save());

    const fields = await readForm(pdf);
    const laid = controlsOn(fields, 0).map(({ field, widget }) => [field.name, widget.rect.y]);
    // From the top of the page, as a control is put over it.
    const want = [
      ['name', 26],
      ['agree', 74],
      ['via', 114],
      ['via', 114],
      ['country', 150],
      ['langs', 200],
    ];
    check(JSON.stringify(laid) === JSON.stringify(want), `laid out ${JSON.stringify(laid)}`);

    const post = fields.find((field) => field.name === 'via')!.widgets[1]!.option!;
    let values: Values = {};
    const answer = (field: string, value: Values[string]) =>
      (values = answered(fields, values, field, value));
    answer('name', 'Ada Lovelace');
    answer('agree', true);
    answer('via', post);
    answer('langs', ['fr', 'bn']);
    answer('country', 'Chile');
    // Put back as the file has it, then answered again.
    answer('country', 'Canada');
    check(!('country' in values), "an answer that is the file's own was kept");
    answer('country', 'Chile');

    const out = await fillForm(pdf, values);
    const back = Object.fromEntries(
      (await readForm(out)).map((field) => [field.name, field.value]),
    );
    const got = { ...back, langs: [...(back.langs as string[])].sort() };
    const filled = {
      name: 'Ada Love',
      agree: true,
      via: post,
      country: 'Chile',
      langs: ['bn', 'fr'],
    };
    check(JSON.stringify(got) === JSON.stringify(filled), `read back ${JSON.stringify(got)}`);
    // Still a form: it can be answered again.
    check((await info(out)).hasForm, 'no longer a form');
  },
};
