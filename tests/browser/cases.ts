// What the unit tests cannot see: real decoders, canvases, encoders and workers.
import { sheetToPdf } from '../../src/convert/sheetToPdf';
import {
  outputSize,
  probe,
  processImage,
  supportedOutputs,
  type Edits,
  type OutFormat,
  type Output,
} from '../../src/editors/image/engine';
import * as sheets from '../../src/editors/sheet/engine';
import {
  blocks,
  canvasOf,
  distance,
  encode,
  oriented,
  perPixel,
  read,
  type Box,
  type RGB,
} from './images';

type Check = (ok: boolean, what: string) => void;
type Case = (check: Check, note: (text: string) => void) => Promise<void>;

export interface Report {
  checks: number;
  failures: string[];
  notes: string[];
}

const path = new URLSearchParams(location.search).get('path');
/** A worker needs OffscreenCanvas, which not every browser build has. */
const hasWorkerPath = typeof OffscreenCanvas === 'function';
let workerResults = 0;

if (path === 'main') {
  // As on Safari before 16.4: no worker is started and canvases are elements.
  Object.assign(window, { OffscreenCanvas: undefined });
} else {
  const Real = window.Worker;
  window.Worker = class extends Real {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options);
      this.addEventListener('message', ({ data }) => {
        if ('result' in data) workerResults++;
      });
    }
  };
}

const png: Output = { format: 'png' };
const jpeg: Output = { format: 'jpeg' };

// --- Independent reference ---

/** The source position behind the centre of an output pixel. */
function sourceAt(x: number, y: number, out: Box | Size, crop: Box, edits: Edits) {
  let s = (x + 0.5) / out.width;
  let t = (y + 0.5) / out.height;
  if (edits.flipH) s = 1 - s;
  if (edits.flipV) t = 1 - t;
  const [a, b] = {
    0: [s, t],
    90: [t, 1 - s],
    180: [1 - s, 1 - t],
    270: [1 - t, s],
  }[edits.rotate ?? 0];
  return [crop.x + a * crop.width, crop.y + b * crop.height] as const;
}

type Size = { width: number; height: number };

/** Source pixels that one output pixel covers, along the more reduced axis. */
function footprint(out: Size, crop: Box, { rotate }: Edits) {
  const sideways = rotate === 90 || rotate === 270;
  return Math.max(
    crop.width / (sideways ? out.height : out.width),
    crop.height / (sideways ? out.width : out.height),
  );
}

interface Expected {
  source: Size;
  /** The colour at a source position, or nothing where a change of colour is too close. */
  paint: (u: number, v: number, margin: number) => ArrayLike<number> | undefined;
  tolerance: number;
}

/** Runs the engine and compares every pixel that can be judged with the reference. */
async function expectPicture(
  check: Check,
  label: string,
  input: Blob,
  edits: Edits,
  { source, paint, tolerance }: Expected,
) {
  const size = outputSize(source, edits);
  const result = await processImage(input, edits, png);
  const image = await read(result.blob);
  const sizes = [result.width, result.height, image.width, image.height].join();
  if (sizes !== [size.width, size.height, size.width, size.height].join()) {
    check(false, `${label}: size ${sizes}, outputSize says ${size.width}x${size.height}`);
    return;
  }
  const crop = edits.crop ?? { x: 0, y: 0, ...source };
  const scale = footprint(size, crop, edits);
  const margin = scale === 1 ? 2 : Math.max(2, 2 * scale);
  let judged = 0;
  let wrong = 0;
  let first = '';
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      const want = paint(...sourceAt(x, y, size, crop, edits), margin);
      if (!want) continue;
      judged++;
      const got = image.at(x, y);
      if (distance(got, want) > tolerance) {
        wrong++;
        first ||= `at ${x},${y} got ${got.slice(0, 3).join()} want ${Array.from(want).join()}`;
      }
    }
  }
  check(judged > 0, `${label}: no pixel could be judged`);
  check(wrong === 0, `${label}: ${wrong} of ${judged} pixels wrong, ${first}`);
}

// --- Labelled cells ---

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

/** A 3x4 grid of numbered colours, stored as the orientation says. */
function grid(width: number, height: number, orientation: number, afterJfif = false) {
  const cell = { width: width / 3, height: height / 4 };
  const rectangles = COLOURS.map((colour, i) => ({
    x: (i % 3) * cell.width,
    y: Math.floor(i / 3) * cell.height,
    ...cell,
    fill: `rgb(${colour.join()})`,
  }));
  const expected: Expected = {
    source: { width, height },
    tolerance: 14,
    paint: (u, v, margin) => {
      const near = (at: number, step: number) => Math.abs(at - Math.round(at / step) * step);
      if (near(u, cell.width) < margin || near(v, cell.height) < margin) return;
      return COLOURS[Math.floor(v / cell.height) * 3 + Math.floor(u / cell.width)];
    },
  };
  const blob = oriented({ width, height }, orientation, 'black', rectangles, afterJfif);
  return { blob, expected, cell };
}

/** The number, from 1, of the cell whose colour is nearest. */
const cellOf = (pixel: ArrayLike<number>) => {
  const distances = COLOURS.map((colour) => distance(colour, pixel));
  return distances.indexOf(Math.min(...distances)) + 1;
};

const ORIENTATIONS = [1, 2, 3, 4, 5, 6, 7, 8];
const CROP = { x: 16, y: 40, width: 64, height: 72 };
const EDITS: Record<string, Edits> = {
  upright: {},
  crop: { crop: CROP },
  'crop+resize': { crop: CROP, resize: { width: 32, height: 36 } },
  'crop+rotate+flip': { crop: CROP, rotate: 90, flipH: true },
  'reduced decode': { resize: { width: 24, height: 32 } },
};

const CASES: Record<string, Case> = {
  async orientation(check) {
    for (const orientation of ORIENTATIONS) {
      for (const afterJfif of [false, true]) {
        const { blob, expected, cell } = grid(96, 128, orientation, afterJfif);
        const input = await blob;
        const label = `EXIF ${orientation}${afterJfif ? ' after JFIF' : ''}`;
        const info = await probe(input);
        check(
          info.width === 96 && info.height === 128,
          `${label}: probe ${info.width}x${info.height}`,
        );
        for (const [name, edits] of Object.entries(EDITS)) {
          await expectPicture(check, `${label} ${name}`, input, edits, expected);
        }
        // One cell, named: the first of the picture as it is seen.
        const crop = { x: 0, y: 0, ...cell };
        const result = await processImage(input, { crop }, png);
        const found = cellOf((await read(result.blob)).at(16, 16));
        check(found === 1, `${label}: crop of cell 1 gave cell ${found}`);
      }
    }
  },

  async 'large crop, reduced decode'(check) {
    const crop = { x: 1536, y: 960, width: 3072, height: 2880 };
    const plain: Edits = { crop, resize: { width: 300, height: 280 } };
    const turned: Edits = { crop, rotate: 270, flipV: true, resize: { width: 70, height: 75 } };
    for (const orientation of ORIENTATIONS) {
      const { blob, expected } = grid(4608, 3840, orientation);
      const input = await blob;
      await expectPicture(check, `EXIF ${orientation} crop+resize`, input, plain, expected);
      // The quarter turns once more, rotated and flipped.
      if (orientation === 6 || orientation === 8) {
        await expectPicture(check, `EXIF ${orientation} crop+rotate+flip`, input, turned, expected);
      }
    }
  },

  async geometry(check) {
    const source = { width: 37, height: 29 };
    const colour = (x: number, y: number) => [x * 6 + 3, y * 8 + 3, (x * 7 + y * 13) & 255];
    const input = await perPixel(source.width, source.height, colour);
    const expected: Expected = {
      source,
      tolerance: 1,
      paint: (u, v) => colour(Math.floor(u), Math.floor(v)),
    };
    for (const rotate of [0, 90, 180, 270] as const) {
      for (const flipH of [false, true]) {
        for (const flipV of [false, true]) {
          for (const crop of [undefined, { x: 5, y: 3, width: 20, height: 17 }]) {
            const edits: Edits = { rotate, flipH, flipV, crop };
            await expectPicture(check, JSON.stringify(edits), input, edits, expected);
          }
        }
      }
    }
    for (const edits of [
      { resize: { width: 100, height: 60 } },
      { rotate: 90, resize: { width: 33, height: 77 } },
      { crop: { x: 2.4, y: 3.6, width: 30.5, height: 20.2 }, rotate: 270 },
      { resize: { width: 1, height: 1 } },
      { resize: { width: 3000, height: 5 } },
    ] satisfies Edits[]) {
      const size = outputSize(source, edits);
      const result = await processImage(input, edits, png);
      const image = await read(result.blob);
      check(
        image.width === size.width && image.height === size.height,
        `${JSON.stringify(edits)}: ${image.width}x${image.height}, outputSize says ${size.width}x${size.height}`,
      );
    }
  },

  // A white block on red, cropped exactly: any red on the edge of the result came from outside.
  async 'crop edges'(check, note) {
    const svgOf = ({ width, height }: Size, box: Box) =>
      new Blob([
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
          `<rect width="${width}" height="${height}" fill="red"/><rect x="${box.x}" y="${box.y}"` +
          ` width="${box.width}" height="${box.height}" fill="white"/></svg>`,
      ]);
    const small = { x: 301, y: 203, width: 999, height: 777 };
    const big = { x: 1001, y: 801, width: 3999, height: 2801 };
    const aligned = { x: 320, y: 480, width: 640, height: 640 };
    const sources = [
      {
        name: '3 MP',
        input: await blocks(2000, 1500, 'red', small, 'white'),
        crop: small,
        widths: [999, 499, 100, 37],
        tolerance: 2,
      },
      {
        // Past 16.7 MP a small result is decoded reduced, by the browser's own filter.
        name: '24 MP, reduced decode',
        input: await blocks(6000, 4000, 'red', big, 'white'),
        crop: big,
        widths: [400, 100, 37],
        tolerance: 6,
      },
      {
        name: 'SVG',
        input: svgOf({ width: 2000, height: 1500 }, small),
        crop: small,
        widths: [999, 499, 100, 37],
        tolerance: 2,
      },
      {
        // Black and white differ in brightness only: JPEG smooths colour across any edge.
        name: 'EXIF 6 JPEG',
        input: await oriented({ width: 1200, height: 1600 }, 6, 'black', [
          { ...aligned, fill: 'white' },
        ]),
        crop: aligned,
        widths: [640, 319, 100],
        tolerance: 8,
      },
    ];
    for (const { name, input, crop, widths, tolerance } of sources) {
      let worst = 0;
      for (const width of widths) {
        for (const rotate of [0, 90] as const) {
          const height = Math.round((crop.height * width) / crop.width);
          const resize = rotate ? { width: height, height: width } : { width, height };
          const result = await processImage(input, { crop, rotate, resize }, png);
          const image = await read(result.blob);
          for (let x = 0; x < image.width; x++) {
            for (const y of [0, image.height - 1]) {
              worst = Math.max(worst, distance(image.at(x, y), [255, 255, 255]));
            }
          }
          for (let y = 0; y < image.height; y++) {
            for (const x of [0, image.width - 1]) {
              worst = Math.max(worst, distance(image.at(x, y), [255, 255, 255]));
            }
          }
        }
      }
      note(`${name}: worst edge value ${worst}`);
      check(worst <= tolerance, `${name}: edge differs from the crop by ${worst}`);
    }
  },

  async 'white behind JPEG'(check) {
    const input = await perPixel(40, 20, (x) => [255, 0, 0, x < 20 ? 255 : 0]);
    const result = await processImage(input, {}, jpeg);
    const image = await read(result.blob);
    check(
      distance(image.at(30, 10), [255, 255, 255]) <= 3,
      `clear part is ${image.at(30, 10).join()}`,
    );
    check(distance(image.at(10, 10), [255, 0, 0]) <= 6, `red part is ${image.at(10, 10).join()}`);
    const kept = await read((await processImage(input, {}, png)).blob);
    check(kept.at(30, 10)[3] === 0, 'PNG lost its transparency');
  },

  async 'no metadata'(check) {
    const input = await (await grid(96, 128, 6)).blob;
    const marks = async (blob: Blob) => {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const text = Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');
      return ['Exif', 'EXIF', 'eXIf', 'SECRETMAKE'].filter((mark) => text.includes(mark));
    };
    check((await marks(input)).length === 2, 'the input has no EXIF to lose');
    const formats = await supportedOutputs();
    check(formats.length === 4, `outputs: ${formats.join()}`);
    for (const format of formats) {
      for (const edits of [{}, { crop: CROP }] satisfies Edits[]) {
        const { blob } = await processImage(input, edits, { format });
        const found = await marks(blob);
        check(
          blob.type === `image/${format}` && !found.length,
          `${format}: ${blob.type} ${found.join()}`,
        );
      }
    }
  },

  async maxBytes(check) {
    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647) % 256;
    const input = await perPixel(320, 240, (x, y) => [(x + random() / 4) % 256, y, random()]);
    for (const format of ['jpeg', 'webp', 'avif', 'png'] satisfies OutFormat[]) {
      const full = (await processImage(input, {}, { format })).blob.size;
      for (const share of [0.6, 0.15]) {
        const maxBytes = Math.floor(full * share);
        const result = await processImage(input, {}, { format, maxBytes });
        const label = `${format} within ${maxBytes}`;
        check(
          result.blob.size > 0 && result.blob.size <= maxBytes,
          `${label}: ${result.blob.size} bytes`,
        );
        // This browser may write a format it cannot show.
        const image = await read(result.blob).catch(() => undefined);
        check(
          !image || (image.width === result.width && image.height === result.height),
          `${label}: says ${result.width}x${result.height}`,
        );
      }
    }
  },

  async abort(check) {
    const { canvas, ctx } = canvasOf(1600, 1200);
    for (let i = 0; i < 2000; i++) {
      ctx.fillStyle = `hsl(${i * 37} 70% 50%)`;
      ctx.fillRect((i * 997) % 1600, (i * 463) % 1200, 60, 40);
    }
    const input = await encode(canvas);
    const outcome = (job: Promise<unknown>) =>
      Promise.race([
        job.then(
          () => 'done',
          (error: Error) => error.name,
        ),
        new Promise<string>((resolve) => setTimeout(() => resolve('pending'), 10_000)),
      ]);
    const running = new AbortController();
    const queued = new AbortController();
    const slow = { format: 'avif' } as const;
    const first = processImage(input, {}, slow, running.signal);
    const second = processImage(input, {}, slow, queued.signal);
    const third = processImage(input, { resize: { width: 80, height: 60 } }, jpeg);
    queued.abort();
    check((await outcome(second)) === 'AbortError', 'the queued job was not rejected');
    setTimeout(() => running.abort(), 100);
    const ended = await outcome(first);
    check(ended === 'AbortError', `the running job ended as ${ended}`);
    check((await outcome(third)) === 'done', 'the next job did not run');
  },

  // iOS 17 and older cannot hold a canvas over 16.7 megapixels. Only this thread can be
  // made to behave so.
  async 'small canvas limit'(check) {
    if (path !== 'main') return;
    const limit = 4096 * 4096;
    const crop = { x: 100, y: 100, width: 5800, height: 3800 };
    const input = await blocks(6000, 4000, 'red', crop, 'white');
    const real = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (
      this: HTMLCanvasElement,
      ...args: unknown[]
    ) {
      if (this.width * this.height > limit) return null;
      return real.apply(this, args as Parameters<typeof real>);
    } as typeof real;
    try {
      for (const [name, edits, output] of [
        ['half size', { crop, resize: { width: 2900, height: 1900 } }, jpeg],
        ['size target', { crop }, { format: 'jpeg', maxBytes: 2e6 }],
      ] as const) {
        const result = await processImage(input, edits, output).catch(
          (error: Error) => error.message,
        );
        if (typeof result === 'string') check(false, `${name}: ${result}`);
        else
          check(result.width * result.height <= limit, `${name}: ${result.width}x${result.height}`);
      }
    } finally {
      HTMLCanvasElement.prototype.getContext = real;
    }
  },

  async 'spreadsheet files'(check) {
    if (path === 'main') return refusesWithoutWorker(check);
    const book = sheets.pasteCells(sheets.emptyWorkbook(), 0, { row: 0, col: 0 }, [
      ['ünï 中文', '2', '2026-12-29', '=B1*21'],
    ]);
    for (const format of ['xlsx', 'xls', 'ods', 'csv'] as const) {
      const back = await sheets.read(await sheets.write(book, format), `a.${format}`);
      const shown = [0, 1, 2, 3].map((col) =>
        sheets.display(sheets.getCell(back.sheets[0]!, 0, col), back),
      );
      check(shown.join() === 'ünï 中文,2,2026-12-29,42', `${format}: ${shown.join()}`);
    }
    const refused = await sheets
      .read(new Blob(['not a workbook']), 'a.xlsx')
      .catch((error: unknown) => error);
    check(refused instanceof sheets.SheetError && refused.code === 'unreadable', 'typed error');
    const controller = new AbortController();
    const reading = sheets.read(new Blob(['a,b']), 'a.csv', controller.signal);
    controller.abort();
    const aborted = await reading.catch((error: Error) => error.name);
    check(aborted === 'AbortError', 'abort');
  },

  async 'spreadsheet to PDF'(check) {
    const book = sheets.pasteCells(sheets.emptyWorkbook(), 0, { row: 0, col: 0 }, [
      ['مرحبا بالعالم', 'বাংলা লেখা', '中文内容', 'Latin'],
    ]);
    const file = await sheets.write(book, 'xlsx');
    const pdf = await (await sheetToPdf('xlsx')(file, 'a')).text();
    check(pdf.startsWith('%PDF-'), 'a PDF');
    const images = pdf.match(/\/Subtype \/Image/g)?.length ?? 0;
    check(images >= 3, `${images} drawn lines`);
  },
};

/** Spreadsheets are only read and written in a worker: without one, both are refused. */
async function refusesWithoutWorker(check: Check) {
  const real = window.Worker;
  Object.assign(window, { Worker: undefined });
  try {
    const refused = await sheets.read(new Blob(['a,b']), 'a.csv').catch((error: unknown) => error);
    check(refused instanceof sheets.SheetError && refused.code === 'unsupported', 'typed error');
  } finally {
    window.Worker = real;
  }
}

async function run(name: string): Promise<Report> {
  const report: Report = { checks: 0, failures: [], notes: [] };
  const check: Check = (ok, what) => {
    report.checks++;
    if (!ok) report.failures.push(what);
  };
  const before = workerResults;
  try {
    await CASES[name](check, (text) => report.notes.push(text));
  } catch (error) {
    check(false, String(error));
  }
  if (path === 'worker' && report.checks) {
    check(workerResults > before, 'no result came from a worker');
  }
  return report;
}

declare global {
  interface Window {
    suite: { names: string[]; hasWorkerPath: boolean; run: typeof run };
  }
}

window.suite = { names: Object.keys(CASES), hasWorkerPath, run };
