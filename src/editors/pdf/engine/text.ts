// Positions of text runs, their reading order, and their text as prose.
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

/**
 * Characters that only stand for others, which search and copy would miss: ligatures, the
 * positional forms of Arabic letters, and CJK radicals.
 */
const STAND_INS = /[\u2E80-\u2EFF\u2F00-\u2FDF\uFB00-\uFB06\uFB50-\uFDFF\uFE70-\uFEFE]/g;

/** Some files leave control characters in their text. */
const clean = (text: string) =>
  text
    .replace(/\p{Cc}|\uFEFF/gu, (c) => (/[\t\n\v\f\r]/.test(c) ? ' ' : ''))
    .replace(STAND_INS, (c) => c.normalize('NFKC'));

export function toTextItems(
  raw: Raw[],
  styles: Record<string, { ascent?: number }>,
  viewport: number[],
  unit: number,
  into: TextItem[],
) {
  for (const item of raw) {
    if (item.str === undefined) continue;
    const str = clean(item.str);
    if (!str) {
      const last = into.at(-1);
      if (item.hasEOL && last) last.endOfLine = true;
      continue;
    }
    const [a, b, c, d, e, f] = multiply(viewport as Matrix, item.transform as Matrix);
    const turn = Math.atan2(b, a);
    const height = Math.hypot(c, d);
    const rise = (styles[item.fontName!]?.ascent || 0.8) * height;
    into.push({
      text: str,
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
  /** A space the file only shows as a gap. */
  added?: boolean;
}

interface Line {
  /** In the order they came. */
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

/** A letter of a script that is written from the right: Hebrew, Arabic and their kin. */
const RTL_LETTER = /(?=\p{L})[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/u;

const readsFromRight = ({ parts }: Line) => parts.some((part) => RTL_LETTER.test(part.item.text));

type Kind = 'rtl' | 'ltr' | 'number' | 'neutral';

function kindOf(text: string): Kind {
  if (RTL_LETTER.test(text)) return 'rtl';
  if (/\p{L}/u.test(text)) return 'ltr';
  return /\p{N}/u.test(text) ? 'number' : 'neutral';
}

/** The runs of a line from the left, with the spaces the file leaves as gaps. */
function fromLeft(line: Line): Placed[] {
  const visual: Placed[] = [];
  let previous: Placed | undefined;
  for (const part of [...line.parts].sort((a, b) => a.along - b.along)) {
    if (previous) {
      const end = previous.along + previous.item.width;
      const spaced = /\s$/.test(previous.item.text) || /^\s/.test(part.item.text);
      if (!spaced && part.along - end > 0.2 * line.size) {
        visual.push({ ...part, item: { ...part.item, text: ' ' }, along: end, added: true });
      }
    }
    visual.push(part);
    previous = part;
  }
  return visual;
}

/** The letters of a line written from each side. Addresses say nothing about its direction. */
function letters(line: Line) {
  const text = fromLeft(line)
    .map((part) => part.item.text)
    .join('')
    .replace(/(?:https?:\/\/|www\.)\S+|\S+@\S+/g, '');
  const all = text.match(/\p{L}/gu) ?? [];
  const rtl = all.filter((c) => RTL_LETTER.test(c)).length;
  return { rtl, ltr: all.length - rtl };
}

/** Which way a page reads, 1 from the right: by most of its letters. */
function pageDirection(lines: Line[]) {
  let balance = 0;
  for (const line of lines) {
    const { rtl, ltr } = letters(line);
    balance += rtl - ltr;
  }
  return balance > 0 ? 1 : 0;
}

/** A line reads as its page does, unless it has no letter of the page's script at all. */
function lineDirection(line: Line, page: number) {
  const { rtl, ltr } = letters(line);
  const [own, other] = page ? [rtl, ltr] : [ltr, rtl];
  return !own && other ? 1 - page : page;
}

interface Run {
  part: Placed;
  /** As in the bidirectional algorithm: odd reads from the right. */
  level: number;
}

/**
 * The runs of a line in reading order. A file lists what it shows, so right-to-left text
 * mostly comes backwards: pdf.js sets right the characters of a run, not the runs of a line.
 * This undoes the reordering of the Unicode bidirectional algorithm, run by run: right-to-
 * left text is level 1, and what reads from the left inside it (numbers, Latin words) 2.
 */
function readingOrder(visual: Placed[], base: number, arabic: boolean) {
  const kinds = visual.map((part) => kindOf(part.item.text));
  // The nearest run not of the kinds to skip, to one side.
  const beside = (from: number, step: number, skip: Kind[]) => {
    let i = from + step;
    while (kinds[i] && skip.includes(kinds[i])) i += step;
    return kinds[i];
  };
  // What holds two numbers together. A hyphen does not after Arabic letters.
  const joiner = arabic ? /^[.,:/\u00A0]$/ : /^[-+.,:/\u00A0]$/;
  const levels = kinds.map((kind, i) => {
    if (kind === 'rtl') return 1;
    if (kind === 'ltr') return base * 2;
    if (kind === 'neutral') return -1;
    const enclosed = [-1, 1].every((step) => beside(i, step, ['neutral', 'number']) === 'rtl');
    return base || enclosed ? 2 : 0;
  });
  // Spaces and punctuation go with what is on both sides of them, else with the line.
  const resolved = levels.map((level, i) => {
    if (level >= 0) return level;
    const numbers = [-1, 1].every((step) => beside(i, step, ['neutral']) === 'number');
    const joined =
      kinds[i - 1] === 'number' && kinds[i + 1] === 'number' && joiner.test(visual[i].item.text);
    if (base && numbers && !joined) return 1;
    const [before, after] = [-1, 1].map((step) => {
      let j = i + step;
      while (levels[j] === -1) j += step;
      return levels[j] ?? 0;
    });
    return before && after ? Math.min(before, after) : base;
  });
  const runs: Run[] = visual.map((part, i) => ({ part, level: resolved[i] }));
  for (const level of [1, 2]) {
    // Each stretch at this level or deeper turns round.
    for (let from = 0; from < runs.length; from++) {
      let to = from;
      while (runs[to]?.level >= level) to++;
      for (let i = from, j = to - 1; i < j; i++, j--) [runs[i], runs[j]] = [runs[j], runs[i]];
      from = to;
    }
  }
  return runs;
}

const BRACKETS = '()[]{}<>«»‹›';

/**
 * The text of a run of a right-to-left line, where what is drawn differs from what was
 * written. `leftmost` is the run the line ends with.
 */
function asWritten({ part, level }: Run, leftmost: Placed, arabic: boolean): string {
  let { text } = part.item;
  // Brackets are drawn mirrored.
  if (level % 2) {
    return text.replace(/[()[\]{}<>«»‹›]/g, (c) => BRACKETS[BRACKETS.indexOf(c) ^ 1]);
  }
  if (kindOf(text) !== 'number') return text;
  // The stop that ends the line can share a run with the number before it.
  if (part === leftmost) text = text.replace(/^([.!?:;,\u060C\u061B\u061F])(.*\d)$/, '$2$1');
  if (!/^[\d\s.,:/+\u2013-]+$/.test(text)) return text;
  // A range in one run is drawn end first.
  const between = arabic ? /(\s*[-+\u2013]\s*)/ : /(\s*\u2013\s*|\s+[-+]\s+)/;
  return text.split(between).reverse().join('');
}

const isArabic = ({ parts }: Line) =>
  parts.some((part) => /\p{Script=Arabic}/u.test(part.item.text));

/**
 * The runs of a page with those of each line in reading order, so that their text joined
 * reads as written. Lines without right-to-left letters stay as the file has them. To be
 * applied once: it changes the text of some runs.
 */
export function inReadingOrder(items: TextItem[]): TextItem[] {
  const ordered: TextItem[] = [];
  const lines = toLines(items);
  const page = pageDirection(lines);
  for (const line of lines) {
    if (!readsFromRight(line)) {
      for (const part of line.parts) ordered.push(part.item);
      continue;
    }
    const arabic = isArabic(line);
    const visual = fromLeft(line);
    const base = lineDirection(line, page);
    const runs = readingOrder(visual, base, arabic);
    const kept = runs.filter((run) => !run.part.added);
    const ends = line.parts.some((part) => part.item.endOfLine);
    kept.forEach((run, i) => {
      const text = base ? asWritten(run, visual[0], arabic) : run.part.item.text;
      ordered.push({ ...run.part.item, text, endOfLine: ends && i === kept.length - 1 });
    });
  }
  return ordered;
}

function lineText(line: Line, page: number): string {
  const visual = fromLeft(line);
  const parts = readsFromRight(line)
    ? readingOrder(visual, lineDirection(line, page), isArabic(line)).map((run) => run.part)
    : visual;
  return parts
    .map((part) => part.item.text)
    .join('')
    .trim();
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
  const page = pageDirection(lines);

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
    const next = lineText(line, page);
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
