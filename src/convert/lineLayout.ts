import { textDirection } from './shared';

// Lines for the blocks the PDF font cannot draw. Each line is one string in one style,
// so the browser shapes and orders it correctly.

/** A block of text to draw, in points. */
export interface LineBlock {
  text: string;
  width: number;
  size: number;
  bold?: boolean;
  color?: string;
  /** A code block: monospace, filled and padded. */
  code?: boolean;
}

export interface Line {
  text: string;
  rtl: boolean;
  /** Left edge of the line, or its right edge when right-to-left. */
  x: number;
  height: number;
  /** From the top of the line. */
  baseline: number;
}

const words = new Intl.Segmenter(undefined, { granularity: 'word' });
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** Pieces a line may break between; punctuation stays with its word. */
function breakUnits(text: string): string[] {
  const units: string[] = [];
  let opening = false;
  for (const { segment } of words.segment(text)) {
    const last = units.at(-1);
    const closing = /^[\p{Pe}\p{Pf}\p{Po}]+$/u.test(segment) && !!last && !/\s$/.test(last);
    if (opening || closing) units[units.length - 1] += segment;
    else units.push(segment);
    opening = /^[\p{Ps}\p{Pi}]+$/u.test(segment);
  }
  return units;
}

export function wrapText(text: string, width: number, measure: (text: string) => number): string[] {
  const lines: string[] = [];
  let line = '';
  const flush = () => {
    lines.push(line.trimEnd());
    line = '';
  };
  for (const unit of breakUnits(text)) {
    const space = !unit.trim();
    if (space && !line && lines.length) continue;
    if (measure((line + unit).trimEnd()) <= width) {
      line += unit;
      continue;
    }
    if (line) flush();
    if (space) continue;
    if (measure(unit) <= width) {
      line = unit;
      continue;
    }
    // A word wider than the line is cut between characters.
    for (const { segment } of graphemes.segment(unit)) {
      if (line && measure(line + segment) > width) flush();
      line += segment;
    }
  }
  if (line || !lines.length) flush();
  return lines;
}

// The line pitch and baseline pdfmake gives Roboto, and Courier for code, at line height 1.2.
const PITCH = 1.406;
const CODE_PITCH = 1.266;
const BASELINE = 0.93;
/** The padding of a code block, as in the vector path. */
const CODE_PADDING = { x: 8, top: 4, bottom: 2 };

export function layoutLines(block: LineBlock, measure: (text: string) => number): Line[] {
  const { text, width, size, code } = block;
  const padding = code ? CODE_PADDING.x : 0;
  const lines = text.split('\n').flatMap((paragraph) => {
    const rtl = !code && textDirection(paragraph) === 'rtl';
    return wrapText(paragraph, width - 2 * padding, measure).map((line): Line => {
      const x = rtl ? width - padding : padding;
      const height = size * (code ? CODE_PITCH : PITCH);
      return { text: line, rtl, x, height, baseline: size * BASELINE };
    });
  });
  if (code) {
    const [first, last] = [lines[0], lines[lines.length - 1]];
    first.height += CODE_PADDING.top;
    first.baseline += CODE_PADDING.top;
    last.height += CODE_PADDING.bottom;
  }
  return lines;
}
