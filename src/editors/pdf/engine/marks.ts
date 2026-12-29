import {
  BlendMode,
  fill,
  LineCapStyle,
  lineTo,
  LineJoinStyle,
  moveTo,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  concatTransformationMatrix,
  rgb,
  setFillingColor,
  setGraphicsState,
  setLineCap,
  setLineJoin,
  setLineWidth,
  setStrokingColor,
  StandardFonts,
  stroke,
  type PDFDocument,
  type PDFFont,
  type PDFImage,
  type PDFPage,
} from '@cantoo/pdf-lib';
import { BASELINE, PITCH, wrapText } from '../../../convert/lineLayout';
import type { Draw } from '../../../convert/lineRender';
import { completeForm } from './form';
import { displayedSize, viewMatrix } from './geometry';
import { drawPicture, embedPicture, PRINT_DPI, readPicture, scaled, withinSide } from './images';
import { breathe } from './queue';
import { PdfError, type Mark, type Size } from './types';
import { geometry, isolate, load, loadDrawer, save } from './writer';

type Of<T extends Mark['type']> = Extract<Mark, { type: T }>;

function colour(value: string) {
  const match = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(value);
  if (!match) throw new PdfError('invalid');
  const [r, g, b] = match.slice(1).map((hex) => parseInt(hex, 16) / 255);
  return rgb(r, g, b);
}

/** Every number is real and every colour readable, before anything is drawn. */
function check(mark: Mark, pages: number) {
  const numbers: unknown[] = [];
  const colours: string[] = [];
  if (mark.type === 'text') numbers.push(mark.x, mark.y, mark.size);
  // Appended one by one: a long stroke has more numbers than a call takes arguments.
  if (mark.type === 'ink') {
    numbers.push(mark.width, mark.opacity ?? 1);
    for (const stroke of mark.points) for (const [x, y] of stroke) numbers.push(x, y);
  }
  if (mark.type === 'highlight') {
    for (const r of mark.rects) numbers.push(r.x, r.y, r.width, r.height);
  }
  if (mark.type === 'shape' || mark.type === 'image') {
    numbers.push(mark.x, mark.y, mark.width, mark.height);
  }
  if (mark.type === 'shape') {
    numbers.push(mark.strokeWidth);
    colours.push(mark.stroke, mark.fill ?? mark.stroke);
  } else if (mark.type !== 'image') {
    colours.push(mark.color);
  }
  colours.forEach(colour);
  const ok = Number.isInteger(mark.page) && mark.page >= 0 && mark.page < pages;
  if (!ok || !numbers.every((n) => Number.isFinite(n))) throw new PdfError('invalid');
}

interface Tools {
  doc: PDFDocument;
  font: () => Promise<PDFFont>;
  drawer: () => Promise<Draw>;
}

/** Pages are drawn in view space: `height - y` turns the caller's y down into y up. */
async function text({ font, drawer, doc }: Tools, page: PDFPage, mark: Of<'text'>, view: Size) {
  const { x, y, size } = mark;
  const value = mark.text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').normalize('NFC');
  if (!value.trim() || !(size > 0)) return;
  // Long lines wrap at the edge of the page.
  const width = Math.max(size * 2, view.width - x);
  const standard = await font();
  const known = new Set(standard.getCharacterSet());
  const plain = Array.from(value).every((c) => c === '\n' || known.has(c.codePointAt(0)!));
  if (plain) {
    const lines = value
      .split('\n')
      .flatMap((line) => wrapText(line, width, (t) => standard.widthOfTextAtSize(t, size)));
    lines.forEach((line, i) => {
      const baseline = view.height - y - size * (BASELINE + i * PITCH);
      page.drawText(line, { x, y: baseline, size, font: standard, color: colour(mark.color) });
    });
    return;
  }
  // The standard fonts hold Latin only; the browser draws the rest.
  const draw = await drawer();
  let top = view.height - y;
  for (const line of draw({ text: value, width, size, color: mark.color })) {
    const image = await doc.embedPng(line.image);
    top -= line.height;
    page.drawImage(image, { x, y: top, width: line.width, height: line.height });
  }
}

function ink({ doc }: Tools, page: PDFPage, mark: Of<'ink'>, view: Size) {
  const strokes = mark.points.filter((points) => points.length);
  if (!strokes.length || !(mark.width > 0)) return;
  const state = page.node.newExtGState(
    'Ink',
    doc.context.obj({ Type: 'ExtGState', CA: Math.min(1, Math.max(0, mark.opacity ?? 1)) }),
  );
  page.pushOperators(
    setGraphicsState(state),
    setStrokingColor(colour(mark.color)),
    setLineWidth(mark.width),
    setLineCap(LineCapStyle.Round),
    setLineJoin(LineJoinStyle.Round),
  );
  // One path, so a faint pen does not darken where it crosses itself.
  for (const [first, ...rest] of strokes) {
    page.pushOperators(moveTo(first[0], view.height - first[1]));
    // A single point is a dot.
    for (const [px, py] of rest.length ? rest : [first]) {
      page.pushOperators(lineTo(px, view.height - py));
    }
  }
  page.pushOperators(stroke());
}

function highlight({ doc }: Tools, page: PDFPage, mark: Of<'highlight'>, view: Size) {
  if (!mark.rects.length) return;
  const state = page.node.newExtGState(
    'Highlight',
    doc.context.obj({ Type: 'ExtGState', BM: BlendMode.Multiply }),
  );
  page.pushOperators(setGraphicsState(state), setFillingColor(colour(mark.color)));
  for (const r of mark.rects) {
    page.pushOperators(rectangle(r.x, view.height - r.y - r.height, r.width, r.height));
  }
  page.pushOperators(fill());
}

function shape(page: PDFPage, mark: Of<'shape'>, view: Size) {
  const { x, width, height, strokeWidth } = mark;
  const y = view.height - mark.y;
  const color = colour(mark.stroke);
  if (mark.shape === 'rect' || mark.shape === 'ellipse') {
    const paint = {
      color: mark.fill === undefined ? undefined : colour(mark.fill),
      // Without one of these pdf-lib fills black, and a width of 0 is a hairline.
      borderColor: strokeWidth > 0 ? color : undefined,
      borderWidth: Math.max(0, strokeWidth),
    };
    if (!paint.color && !paint.borderColor) return;
    const box = {
      x: Math.min(x, x + width),
      y: Math.min(y, y - height),
      width: Math.abs(width),
      height: Math.abs(height),
    };
    if (mark.shape === 'rect') page.drawRectangle({ ...box, ...paint });
    else {
      const [rx, ry] = [box.width / 2, box.height / 2];
      page.drawEllipse({ x: box.x + rx, y: box.y + ry, xScale: rx, yScale: ry, ...paint });
    }
    return;
  }
  if (!(strokeWidth > 0)) return;
  const end = { x: x + width, y: y - height };
  const line = { thickness: strokeWidth, color, lineCap: LineCapStyle.Round };
  page.drawLine({ start: { x, y }, end, ...line });
  if (mark.shape === 'arrow' && (width || height)) {
    const angle = Math.atan2(-height, width);
    const length = Math.min(Math.hypot(width, height), Math.max(8, 4 * strokeWidth));
    for (const side of [-1, 1]) {
      const turn = angle + Math.PI + (side * Math.PI) / 6;
      const barb = { x: end.x + length * Math.cos(turn), y: end.y + length * Math.sin(turn) };
      page.drawLine({ start: end, end: barb, ...line });
    }
  }
}

export async function applyMarks(
  pdf: Blob,
  marks: Mark[],
  options: { flatten?: boolean } = {},
  signal?: AbortSignal,
): Promise<Blob> {
  const doc = await load(pdf);
  const pages = doc.getPages();
  for (const mark of marks) check(mark, pages.length);

  let font: Promise<PDFFont> | undefined;
  let drawer: Promise<Draw> | undefined;
  const tools: Tools = {
    doc,
    font: () => (font ??= doc.embedFont(StandardFonts.Helvetica)),
    drawer: () => (drawer ??= loadDrawer()),
  };

  // A picture used in several places is embedded once, sharp enough for the largest.
  const largest = new Map<Blob, number>();
  for (const mark of marks) {
    if (mark.type !== 'image') continue;
    const side = Math.max(Math.abs(mark.width), Math.abs(mark.height));
    largest.set(mark.image, Math.max(largest.get(mark.image) ?? 0, side));
  }
  const images = new Map<Blob, { image: PDFImage; orientation: number }>();
  const picture = async (blob: Blob) => {
    let entry = images.get(blob);
    if (!entry) {
      const side = Math.ceil((largest.get(blob)! / 72) * PRINT_DPI);
      const read = await readPicture(
        blob,
        (natural, vector) =>
          vector
            ? withinSide(scaled(natural, side / Math.max(natural.width, natural.height)))
            : withinSide(natural, side),
        signal,
      );
      entry = { image: await embedPicture(doc, read), orientation: read.orientation };
      images.set(blob, entry);
    }
    return entry;
  };

  // A widget is drawn over the page: it has to be part of it for a mark to go on top.
  const flat = options.flatten ? await completeForm(doc, {}, true, signal) : new Set<PDFPage>();
  // What the page leaves of its graphics state must not reach the marks.
  const marked = new Set(marks.map((mark) => pages[mark.page]));
  await isolate(
    doc,
    [...marked].filter((page) => !flat.has(page)),
    signal,
  );

  for (const mark of marks) {
    await breathe(signal);
    const page = pages[mark.page];
    const where = geometry(page);
    const view = displayedSize(where);
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...viewMatrix(where)));
    if (mark.type === 'text') await text(tools, page, mark, view);
    else if (mark.type === 'ink') ink(tools, page, mark, view);
    else if (mark.type === 'highlight') highlight(tools, page, mark, view);
    else if (mark.type === 'shape') shape(page, mark, view);
    else {
      const { image, orientation } = await picture(mark.image);
      const { x, width, height } = mark;
      const y = view.height - mark.y - height;
      drawPicture(page, image, orientation, { x, y, width, height });
    }
    page.pushOperators(popGraphicsState());
  }
  return save(doc);
}
