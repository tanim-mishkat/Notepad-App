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

const segmenters: Partial<Record<'word' | 'grapheme', Intl.Segmenter>> = {};

/** `Intl.Segmenter`, or without it: words split at spaces, long ones at any code point. */
export function segment(granularity: 'word' | 'grapheme', text: string): string[] {
  if (typeof Intl.Segmenter !== 'function') {
    return granularity === 'word' ? text.split(/(\s+)/).filter(Boolean) : Array.from(text);
  }
  const segmenter = (segmenters[granularity] ??= new Intl.Segmenter(undefined, { granularity }));
  return Array.from(segmenter.segment(text), (part) => part.segment);
}

/** Pieces a line may break between; punctuation stays with its word. */
function breakUnits(text: string): string[] {
  const units: string[] = [];
  let opening = false;
  for (const word of segment('word', text)) {
    const last = units.at(-1);
    const closing = /^[\p{Pe}\p{Pf}\p{Po}]+$/u.test(word) && !!last && !/\s$/.test(last);
    if (opening || closing) units[units.length - 1] += word;
    else units.push(word);
    opening = /^[\p{Ps}\p{Pi}]+$/u.test(word);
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
    for (const character of segment('grapheme', unit)) {
      if (line && measure(line + character) > width) flush();
      line += character;
    }
  }
  if (line || !lines.length) flush();
  return lines;
}

// The line pitch and baseline pdfmake gives Roboto, and Courier for code, at line height 1.2.
export const PITCH = 1.406;
const CODE_PITCH = 1.266;
export const BASELINE = 0.93;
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
