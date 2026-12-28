import roboto from 'pdfmake/build/fonts/Roboto';
import { layoutLines, type Line, type LineBlock } from './lineLayout';

/** Pixels per point. */
const SCALE = 2;
const FILL = '#f2f2f2';
// The PDF's own font, so that rendered Latin text matches the text around it.
const FAMILY = 'NoteRoboto';
const FACES = [
  ['Roboto-Regular.ttf', 'normal'],
  ['Roboto-Medium.ttf', 'bold'],
];

/** One line of a block as a pdfmake image. */
export interface LineImage {
  image: string;
  width: number;
  height: number;
}

export type Draw = (block: LineBlock) => LineImage[];

let fonts: Promise<unknown> | undefined;

const loadFonts = () =>
  Promise.all(
    FACES.map(async ([file, weight]) => {
      const data = Uint8Array.from(atob(roboto.vfs[file].data), (c) => c.charCodeAt(0));
      document.fonts.add(await new FontFace(FAMILY, data, { weight }).load());
    }),
  );

const fontOf = ({ size, bold, code }: LineBlock) =>
  code
    ? `${size}px "Courier New", monospace`
    : `${bold ? 'bold ' : ''}${size}px ${FAMILY}, system-ui, sans-serif`;

export interface DrawOptions {
  /** Text alone, to lay over something, instead of on white. */
  transparent?: boolean;
  /** Make the block only as wide as its longest line. */
  shrink?: boolean;
}

/** Draws text with the browser, which covers every script the device has a font for. */
export async function createLineDrawer({ transparent, shrink }: DrawOptions = {}): Promise<Draw> {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { alpha: !!transparent });
  if (!context) throw new Error('This device cannot draw PDF pages');
  // The font is only for looks: without it text is drawn in the system's, and the next
  // export tries again.
  await (fonts ??= loadFonts().catch(() => {
    fonts = undefined;
  }));

  function draw(block: LineBlock, font: string, line: Line): LineImage {
    context!.font = font;
    const { actualBoundingBoxAscent: up, actualBoundingBoxDescent: down } = context!.measureText(
      line.text,
    );
    // Tall marks first use the room below the line; only then does the line grow.
    const height = Math.max(line.height, Math.ceil(up + down));
    const baseline = Math.min(Math.max(line.baseline, up), height - down);

    // Never wider than the space it goes into.
    canvas.width = Math.floor(block.width * SCALE);
    canvas.height = Math.round(height * SCALE);
    context!.setTransform(SCALE, 0, 0, SCALE, 0, 0);
    if (!transparent) {
      context!.fillStyle = block.code ? FILL : 'white';
      context!.fillRect(0, 0, block.width, height + 1);
    }
    context!.fillStyle = block.color ?? 'black';
    context!.font = font;
    context!.direction = line.rtl ? 'rtl' : 'ltr';
    context!.textAlign = line.rtl ? 'right' : 'left';
    context!.fillText(line.text, line.x, baseline);
    return {
      image: canvas.toDataURL('image/png'),
      width: canvas.width / SCALE,
      height: canvas.height / SCALE,
    };
  }

  return (block) => {
    const font = fontOf(block);
    const measure = (text: string) => {
      context.font = font;
      return context.measureText(text).width;
    };
    let lines = layoutLines(block, measure);
    if (shrink) {
      const width = Math.ceil(Math.max(1, ...lines.map((line) => measure(line.text))));
      block = { ...block, width };
      lines = lines.map((line) => (line.rtl ? { ...line, x: width } : line));
    }
    return lines.map((line) => draw(block, font, line));
  };
}
