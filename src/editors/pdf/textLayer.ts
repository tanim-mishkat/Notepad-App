// Text runs as selectable spans over the page, and the same runs as copied text. Pure.
import type { TextItem } from './engine';

const radians = (item: TextItem) => (item.angle * Math.PI) / 180;

/** Along the run's own baseline, and across it. */
function placed(item: TextItem) {
  const turn = radians(item);
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  return { along: item.x * cos + item.y * sin, across: item.y * cos - item.x * sin };
}

/** What stands between two runs that follow each other: nothing, a space or a new line. */
export function separator(before: TextItem, after: TextItem): '' | ' ' | '\n' {
  if (before.endOfLine) return '\n';
  const size = Math.min(before.height, after.height);
  const [a, b] = [placed(before), placed(after)];
  if (Math.abs(before.angle - after.angle) >= 1 || Math.abs(a.across - b.across) > 0.5 * size) {
    return '\n';
  }
  if (/\s$/.test(before.text) || /^\s/.test(after.text)) return '';
  const rtl = before.dir === 'rtl';
  const gap = rtl ? a.along - (b.along + after.width) : b.along - (a.along + before.width);
  // A wide gap with no space in the file.
  return gap > 0.2 * size ? ' ' : '';
}

/** Runs, whole or in part, as the text they read as. */
export function joinRuns(runs: { item: TextItem; text: string }[]): string {
  let text = '';
  runs.forEach((run, i) => {
    if (i) text += separator(runs[i - 1]!.item, run.item);
    text += run.text;
  });
  return text;
}

export interface SpanBox {
  left: number;
  top: number;
  fontSize: number;
  transform: string;
}

/**
 * Where a run's span goes on a page drawn at `scale`. `natural` is how wide the browser
 * sets the text at a font size of 1: the span is stretched to the width the page gives it.
 */
export function spanBox(item: TextItem, scale: number, natural: number): SpanBox {
  const fontSize = item.height * scale;
  const stretch = natural > 0 ? (item.width * scale) / (natural * fontSize) : 1;
  const turn = item.angle ? `rotate(${item.angle}deg) ` : '';
  return {
    left: item.x * scale,
    top: item.y * scale,
    fontSize,
    transform: `${turn}scaleX(${Number.isFinite(stretch) && stretch > 0 ? +stretch.toFixed(4) : 1})`,
  };
}

/** A stretch of a run as a box turned like the run, for a highlight. */
export interface PartBox {
  x: number;
  y: number;
  width: number;
  height: number;
  angle: number;
}

/**
 * Characters `from` to `to` of a run. `measure` gives the width of a piece of its text in
 * any unit; without one, every character is taken to be as wide as the next.
 */
export function partBox(
  item: TextItem,
  from: number,
  to: number,
  measure: (text: string) => number = (text) => text.length,
): PartBox {
  const whole = measure(item.text) || 1;
  const start = measure(item.text.slice(0, from)) / whole;
  const end = to >= item.text.length ? 1 : measure(item.text.slice(0, to)) / whole;
  // A right-to-left run starts at its right end.
  const offset = (item.dir === 'rtl' ? 1 - end : start) * item.width;
  const turn = radians(item);
  return {
    x: item.x + offset * Math.cos(turn),
    y: item.y + offset * Math.sin(turn),
    width: Math.max(0, end - start) * item.width,
    height: item.height,
    angle: item.angle,
  };
}

/**
 * The stretch of a run's text that a range covers. A range may end just before a run
 * without being in it (a triple click ends at the start of the next line): that is none of it.
 */
function within(range: Range, text: Node, length: number): [number, number] {
  // Where the range begins and ends, seen from the two ends of the text: -1 is before it.
  const startsAfterStart = range.comparePoint(text, 0) < 0;
  const endsBeforeEnd = range.comparePoint(text, length) > 0;
  return [
    !startsAfterStart ? 0 : range.startContainer === text ? range.startOffset : length,
    !endsBeforeEnd ? length : range.endContainer === text ? range.endOffset : 0,
  ];
}

/** The runs of each page's text layer in the document, for copying a selection out of it. */
export const layerItems = new WeakMap<Element, TextItem[]>();

/**
 * What is selected in the text layers under `root`, as it reads: runs joined by their
 * places on the page, pages by an empty line. Empty when nothing of them is selected.
 */
export function selectedText(root: Element, selection: Selection | null): string {
  if (!selection || selection.isCollapsed || !selection.rangeCount) return '';
  const range = selection.getRangeAt(0);
  const pages: string[] = [];
  for (const layer of root.querySelectorAll('.pdf-text')) {
    const items = layerItems.get(layer);
    if (!items || !range.intersectsNode(layer)) continue;
    const runs: { item: TextItem; text: string }[] = [];
    for (const span of layer.querySelectorAll<HTMLElement>('span[data-i]')) {
      if (!range.intersectsNode(span)) continue;
      const item = items[Number(span.dataset.i)];
      const node = span.firstChild;
      if (!item || !node) continue;
      const [from, to] = within(range, node, item.text.length);
      if (to > from) runs.push({ item, text: item.text.slice(from, to) });
    }
    if (runs.length) pages.push(joinRuns(runs));
  }
  return pages.join('\n\n');
}
