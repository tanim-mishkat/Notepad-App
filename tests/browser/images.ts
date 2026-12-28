// Inputs made in the page, so no binary fixtures are committed, and a way to read results.

export type RGB = [number, number, number];

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function canvasOf(width: number, height: number) {
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  return { canvas, ctx };
}

export function encode(canvas: HTMLCanvasElement, type = 'image/png'): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        canvas.width = canvas.height = 0;
        if (blob) resolve(blob);
        else reject(new Error(`could not make ${type}`));
      },
      type,
      1,
    );
  });
}

/** A PNG with `colour(x, y)` at every pixel. */
export function perPixel(
  width: number,
  height: number,
  colour: (x: number, y: number) => number[],
) {
  const { canvas, ctx } = canvasOf(width, height);
  const image = ctx.createImageData(width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a = 255] = colour(x, y);
      image.data.set([r, g, b, a], (y * width + x) * 4);
    }
  }
  ctx.putImageData(image, 0, 0);
  return encode(canvas);
}

/** Flat rectangles over a background, as PNG. */
export function blocks(width: number, height: number, ground: string, box: Box, fill: string) {
  const { canvas, ctx } = canvasOf(width, height);
  ctx.fillStyle = ground;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = fill;
  ctx.fillRect(box.x, box.y, box.width, box.height);
  return encode(canvas);
}

/** Upright position to the position in the stored pixels, for each EXIF orientation. */
const STORED: ((u: number, v: number, w: number, h: number) => [number, number])[] = [
  (u, v) => [u, v],
  (u, v, w) => [w - u, v],
  (u, v, w, h) => [w - u, h - v],
  (u, v, _, h) => [u, h - v],
  (u, v) => [v, u],
  (u, v, _, h) => [v, h - u],
  (u, v, w, h) => [w - v, h - u],
  (u, v, w) => [w - v, u],
];

const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
const short = (n: number) => [n >> 8, n & 255];
const long = (n: number) => [...short(n >>> 16), ...short(n & 0xffff)];

/** An EXIF segment with an orientation, a camera maker and a GPS position. */
function exif(orientation: number): number[] {
  const entry = (tag: number, type: number, count: number, value: number[]) => [
    ...short(tag),
    ...short(type),
    ...long(count),
    ...value,
  ];
  const maker = ascii('SECRETMAKE\0\0');
  // Offsets count from the TIFF header: IFD0 is at 8, the maker at 50, the GPS IFD at 62.
  const tiff = [
    ...ascii('MM'),
    ...short(42),
    ...long(8),
    ...short(3),
    ...entry(0x010f, 2, 11, long(50)),
    ...entry(0x0112, 3, 1, [...short(orientation), 0, 0]),
    ...entry(0x8825, 4, 1, long(62)),
    ...long(0),
    ...maker,
    ...short(2),
    ...entry(1, 2, 2, [...ascii('N\0'), 0, 0]),
    ...entry(2, 5, 3, long(92)),
    ...long(0),
    ...[51, 1, 30, 1, 0, 1].flatMap(long),
  ];
  const body = [...ascii('Exif\0\0'), ...tiff];
  return [0xff, 0xe1, ...short(body.length + 2), ...body];
}

/** `jpeg` with the segment first, as cameras write it, or after the JFIF header. */
async function tagged(jpeg: Blob, orientation: number, afterJfif: boolean): Promise<Blob> {
  const bytes = new Uint8Array(await jpeg.arrayBuffer());
  const jfif = bytes[2] === 0xff && bytes[3] === 0xe0;
  const at = afterJfif && jfif ? 4 + ((bytes[4] << 8) | bytes[5]) : 2;
  const segment = new Uint8Array(exif(orientation));
  return new Blob([bytes.subarray(0, at), segment, bytes.subarray(at)], { type: 'image/jpeg' });
}

/**
 * A JPEG that shows `rectangles` (in upright coordinates, over `ground`) once its EXIF
 * orientation is applied.
 */
export function oriented(
  { width, height }: { width: number; height: number },
  orientation: number,
  ground: string,
  rectangles: (Box & { fill: string })[],
  afterJfif = false,
) {
  const sideways = orientation >= 5;
  const stored = sideways ? { w: height, h: width } : { w: width, h: height };
  const { canvas, ctx } = canvasOf(stored.w, stored.h);
  ctx.fillStyle = ground;
  ctx.fillRect(0, 0, stored.w, stored.h);
  const place = STORED[orientation - 1];
  for (const { x, y, width: w, height: h, fill } of rectangles) {
    const [ax, ay] = place(x, y, stored.w, stored.h);
    const [bx, by] = place(x + w, y + h, stored.w, stored.h);
    ctx.fillStyle = fill;
    ctx.fillRect(Math.min(ax, bx), Math.min(ay, by), Math.abs(bx - ax), Math.abs(by - ay));
  }
  return encode(canvas, 'image/jpeg').then((jpeg) => tagged(jpeg, orientation, afterJfif));
}

export async function read(blob: Blob) {
  const bitmap = await createImageBitmap(blob);
  const { width, height } = bitmap;
  const { canvas, ctx } = canvasOf(width, height);
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const { data } = ctx.getImageData(0, 0, width, height);
  canvas.width = canvas.height = 0;
  return {
    width,
    height,
    at: (x: number, y: number) => data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4),
  };
}

/** The largest difference on any of red, green and blue. */
export const distance = (a: ArrayLike<number>, b: ArrayLike<number>) =>
  Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
