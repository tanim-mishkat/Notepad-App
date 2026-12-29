// Find in a drawn document: its text as one folded string, and matches led back to it.
import { fold, type Hit } from '../pdf/find';

export interface DocIndex {
  /** Everything there is to read, folded, with one space between blocks. */
  text: string;
  nodes: Text[];
  /** Where in `text` each node begins. */
  starts: Int32Array;
}

/** Elements whose text does not run on from what stands before them. */
const BREAKS = new Set('section article header footer p br div table tr td li ol'.split(' '));

const isSpace = (code: number) => code === 32 || (code >= 9 && code <= 13);

/**
 * A node's text folded as it joins what came before: `spaced` says that ended in a space,
 * and two are never kept. `each` hears where every folded character came from, and of a
 * mark folded away to nothing, with `kept` false.
 */
function foldNode(
  data: string,
  spaced: boolean,
  each?: (from: number, to: number, kept: boolean) => void,
) {
  let text = '';
  let at = 0;
  for (const char of data) {
    const end = at + char.length;
    const code = char.charCodeAt(0);
    // Most of any document, and the same as folding it.
    const folded = code < 128 ? (isSpace(code) ? ' ' : char.toLowerCase()) : fold(char);
    if (!folded) each?.(at, end, false);
    for (const unit of folded) {
      if (unit === ' ' && spaced) continue;
      spaced = unit === ' ';
      text += unit;
      if (each) for (let i = 0; i < unit.length; i++) each(at, end, true);
    }
    at = end;
  }
  return { text, spaced };
}

/** Longest the reading holds the screen before it lets it draw and take input. */
const SLICE_MS = 8;

/** Reads all the text under `root`, never for long without a pause. */
export async function indexText(
  root: Element,
  pause: () => Promise<void> = () => new Promise((resolve) => setTimeout(resolve)),
): Promise<DocIndex> {
  const walker = root.ownerDocument.createTreeWalker(
    root,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
  );
  const parts: string[] = [];
  const nodes: Text[] = [];
  const starts: number[] = [];
  let length = 0;
  // Nothing yet is as good as a space: the text does not open with one.
  let spaced = true;
  let broken = false;
  let last = performance.now();
  for (let seen = 1; walker.nextNode(); seen++) {
    const node = walker.currentNode;
    if (node.nodeType !== Node.TEXT_NODE) {
      broken ||= BREAKS.has((node as Element).localName);
      continue;
    }
    if (broken && !spaced) {
      parts.push(' ');
      length++;
      spaced = true;
    }
    broken = false;
    const folded = foldNode((node as Text).data, spaced);
    spaced = folded.spaced;
    if (!folded.text) continue;
    nodes.push(node as Text);
    starts.push(length);
    parts.push(folded.text);
    length += folded.text.length;
    if (seen % 256 === 0 && performance.now() - last >= SLICE_MS) {
      await pause();
      last = performance.now();
    }
  }
  return { text: parts.join(''), nodes, starts: Int32Array.from(starts) };
}

/** The node that holds the folded character at `offset`: the last to begin at or before it. */
function nodeAt({ starts }: DocIndex, offset: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (starts[middle]! <= offset) low = middle;
    else high = middle - 1;
  }
  return low;
}

/** The stretches of the document a match covers, one for each node it runs through. */
export function rangesOf(index: DocIndex, { start, end }: Hit): Range[] {
  const ranges: Range[] = [];
  for (let at = nodeAt(index, start); at < index.nodes.length; at++) {
    const begins = index.starts[at]!;
    if (begins >= end) break;
    const node = index.nodes[at]!;
    let offset = begins;
    let from = -1;
    let to = -1;
    const spaced = begins === 0 || index.text[begins - 1] === ' ';
    foldNode(node.data, spaced, (first, after, kept) => {
      // An accent goes with the letter it sits on.
      if (!kept) return void (to === first && (to = after));
      if (offset >= start && offset < end) {
        if (from < 0) from = first;
        to = after;
      }
      offset++;
    });
    if (from < 0) continue;
    const range = node.ownerDocument.createRange();
    range.setStart(node, from);
    range.setEnd(node, to);
    ranges.push(range);
  }
  return ranges;
}

/** Where a match begins on screen, or nothing when it is not drawn. */
export function rectOf(index: DocIndex, hit: Hit): DOMRect | undefined {
  const rect = rangesOf(index, hit)[0]?.getBoundingClientRect?.();
  return rect && (rect.width || rect.height) ? rect : undefined;
}

/**
 * The first of `hits` that ends at or below `top` on screen, by halving: matches lie in
 * the order they are read, which is nearly the order they are drawn. Their count when
 * every one is above.
 */
export function firstBelow(index: DocIndex, hits: Hit[], top: number): number {
  const bottom = (at: number) => rectOf(index, hits[at]!)?.bottom ?? -Infinity;
  let low = 0;
  let high = hits.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (bottom(middle) < top) low = middle + 1;
    else high = middle;
  }
  return low;
}
