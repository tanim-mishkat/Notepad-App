// The PDF engine where the unit tests cannot go: pdf.js drawing pages, its worker and files,
// canvases, decoders.
import { degrees, PDFDocument, PDFName, PDFString, rgb, StandardFonts } from '@cantoo/pdf-lib';
import {
  applyMarks,
  compress,
  extractText,
  fillForm,
  imagesToPdf,
  info,
  open,
  pageToImage,
  readForm,
  type Mark,
} from '../../src/editors/pdf/engine';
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

export const pdfCases: Record<string, Case> = {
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
};
