// Positions of text runs, and their order as prose.
import { multiply, type Matrix } from './geometry';
import type { TextItem } from './types';

/** A run as pdf.js gives it; marked-content entries have no `str`. */
interface Raw {
  str?: string;
  dir?: string;
  transform?: number[];
  width?: number;
  fontName?: string;
  hasEOL?: boolean;
}

export function toTextItems(
  raw: Raw[],
  styles: Record<string, { ascent?: number }>,
  viewport: number[],
  unit: number,
  into: TextItem[],
) {
  for (const item of raw) {
    if (item.str === undefined) continue;
    if (!item.str) {
      const last = into.at(-1);
      if (item.hasEOL && last) last.endOfLine = true;
      continue;
    }
    const [a, b, c, d, e, f] = multiply(viewport as Matrix, item.transform as Matrix);
    const turn = Math.atan2(b, a);
    const height = Math.hypot(c, d);
    const rise = (styles[item.fontName!]?.ascent || 0.8) * height;
    into.push({
      text: item.str,
      x: e + rise * Math.sin(turn),
      y: f - rise * Math.cos(turn),
      width: item.width! * unit,
      height,
      angle: Math.round((turn * 18000) / Math.PI) / 100 || 0,
      dir: item.dir === 'rtl' ? 'rtl' : 'ltr',
      endOfLine: !!item.hasEOL,
    });
  }
}

interface Placed {
  item: TextItem;
  /** Along the line and across it, in the text's own direction. */
  along: number;
  base: number;
}

interface Line {
  parts: Placed[];
  angle: number;
  base: number;
  size: number;
  from: number;
  to: number;
}

function place(item: TextItem): Placed {
  const turn = (item.angle * Math.PI) / 180;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  return {
    item,
    along: item.x * cos + item.y * sin,
    // The baseline, a fixed share below the top.
    base: item.y * cos - item.x * sin + 0.8 * item.height,
  };
}

/** Runs that follow each other in the file on one baseline. */
function toLines(items: TextItem[]): Line[] {
  const lines: Line[] = [];
  for (const item of items) {
    const placed = place(item);
    const { along, base } = placed;
    const line = lines.at(-1);
    if (
      line &&
      Math.abs(line.angle - item.angle) < 1 &&
      Math.abs(line.base - base) < 0.5 * Math.min(line.size, item.height)
    ) {
      line.parts.push(placed);
      line.size = Math.max(line.size, item.height);
      line.from = Math.min(line.from, along);
      line.to = Math.max(line.to, along + item.width);
    } else {
      const to = along + item.width;
      lines.push({ parts: [placed], angle: item.angle, base, size: item.height, from: along, to });
    }
  }
  return lines;
}

function lineText({ parts, size }: Line): string {
  const rtl = parts.filter((part) => part.item.dir === 'rtl').length * 2 > parts.length;
  parts.sort((a, b) => (rtl ? b.along - a.along : a.along - b.along));
  let text = '';
  let previous: Placed | undefined;
  for (const part of parts) {
    if (previous) {
      const gap = rtl
        ? previous.along - (part.along + part.item.width)
        : part.along - (previous.along + previous.item.width);
      // A wide gap with no space in the file.
      if (gap > 0.2 * size && !/\s$/.test(text) && !/^\s/.test(part.item.text)) text += ' ';
    }
    text += part.item.text;
    previous = part;
  }
  return text.trim();
}

/** Lines next to each other, as in columns, where the file's own order is the better one. */
function sideBySide(lines: Line[]) {
  const sorted = [...lines].sort((a, b) => a.base - b.base);
  return sorted.some((line, i) => {
    const above = sorted[i - 1];
    return (
      above?.angle === line.angle &&
      line.base - above.base < 0.5 * line.size &&
      (line.from > above.to || above.from > line.to)
    );
  });
}

/** One page as plain text: lines in reading order, a blank line between paragraphs. */
export function toPlainText(items: TextItem[]): string {
  const lines = toLines(items.filter((item) => item.text.trim()));
  if (!sideBySide(lines)) lines.sort((a, b) => a.angle - b.angle || a.base - b.base);

  // The usual line pitch, as a share of the font size.
  const pitches = lines
    .slice(1)
    .map((line, i) => (line.base - lines[i].base) / lines[i].size)
    .filter((pitch) => pitch > 0.5)
    .sort((a, b) => a - b);
  const usual = Math.min(1.5, pitches[Math.floor((pitches.length - 1) / 2)] ?? 1.2);

  let text = '';
  let previous: Line | undefined;
  for (const line of lines) {
    const next = lineText(line);
    if (previous) {
      const pitch = (line.base - previous.base) / previous.size;
      const apart =
        pitch < 0 || pitch > usual * 1.25 || Math.abs(line.size / previous.size - 1) > 0.2;
      text += apart ? '\n\n' : '\n';
    }
    text += next;
    previous = line;
  }
  return text;
}
