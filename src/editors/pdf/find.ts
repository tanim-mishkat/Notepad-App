// Find in a document: text folded for matching, and matches led back to their runs. Pure.
import type { TextItem } from './engine';
import { separator } from './textLayer';

export interface PageIndex {
  /** The page as one folded string. */
  text: string;
  /** For each folded character, the run it came from (-1 between runs) and where in it. */
  run: Int32Array;
  from: Int32Array;
  to: Int32Array;
}

// Letters a font may give for the Arabic ones a reader types: heh, yeh (twice) and kaf.
const ARABIC: Record<string, string> = {
  '\u06be': '\u0647',
  '\u06cc': '\u064a',
  '\u0649': '\u064a',
  '\u06a9': '\u0643',
};

/** Without case, accents or ligatures, and with any white space as one space. */
export function fold(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[\u06be\u06cc\u0649\u06a9]/g, (letter) => ARABIC[letter]!)
    .replace(/\s+/g, ' ');
}

export function indexPage(items: TextItem[]): PageIndex {
  let text = '';
  const run: number[] = [];
  const from: number[] = [];
  const to: number[] = [];
  const push = (folded: string, item: number, start: number, end: number) => {
    for (const unit of folded) {
      // White space is one space, however much of it there is.
      if (unit === ' ' && text.endsWith(' ')) continue;
      text += unit;
      for (let i = 0; i < unit.length; i++) {
        run.push(item);
        from.push(start);
        to.push(end);
      }
    }
  };
  items.forEach((item, index) => {
    if (index && separator(items[index - 1]!, item)) push(' ', -1, 0, 0);
    let at = 0;
    for (const char of item.text) {
      push(fold(char), index, at, at + char.length);
      at += char.length;
    }
  });
  return {
    text,
    run: Int32Array.from(run),
    from: Int32Array.from(from),
    to: Int32Array.from(to),
  };
}

export interface Hit {
  start: number;
  end: number;
}

/** Every place the folded `query` stands in the page, none overlapping another. */
export function findIn({ text }: Pick<PageIndex, 'text'>, query: string): Hit[] {
  const hits: Hit[] = [];
  if (!query) return hits;
  for (let at = text.indexOf(query); at >= 0; at = text.indexOf(query, at + query.length)) {
    hits.push({ start: at, end: at + query.length });
  }
  return hits;
}

/** The stretches of runs a hit covers, in order. */
export function hitParts(index: PageIndex, { start, end }: Hit) {
  const parts: { item: number; from: number; to: number }[] = [];
  for (let i = start; i < end; i++) {
    const item = index.run[i]!;
    if (item < 0) continue;
    const last = parts.at(-1);
    if (last?.item === item) {
      last.from = Math.min(last.from, index.from[i]!);
      last.to = Math.max(last.to, index.to[i]!);
    } else parts.push({ item, from: index.from[i]!, to: index.to[i]! });
  }
  return parts;
}

/** A match in the document: its page and its number on that page. */
export interface Found {
  page: number;
  hit: number;
}

/** Hits per page, as one list in reading order. Pages not searched yet hold none. */
export function flatten(pages: (Hit[] | undefined)[]): Found[] {
  return pages.flatMap((hits, page) => (hits ?? []).map((_, hit) => ({ page, hit })));
}

/** The next or previous of `count` matches, going round at the ends. */
export const step = (current: number, count: number, by: 1 | -1) =>
  count ? (current + by + count) % count : -1;

/** The first match on `page` or after it; the first of all when there is none after. */
export function firstFrom(found: Found[], page: number): number {
  const at = found.findIndex((match) => match.page >= page);
  return found.length ? Math.max(0, at) : -1;
}

/** Longest the search holds the screen before it lets it draw and take input. */
const SLICE_MS = 8;

/**
 * Looks through every page for the folded `query`, starting at `from` and going round, a
 * page at a time and never for long without a pause. Resolves false when it was stopped.
 */
export async function runFind(
  count: number,
  textOf: (page: number) => Promise<string>,
  query: string,
  from: number,
  onPage: (page: number, hits: Hit[]) => void,
  signal: AbortSignal,
  pause: () => Promise<void> = () => new Promise((resolve) => setTimeout(resolve)),
): Promise<boolean> {
  let last = performance.now();
  for (let i = 0; i < count; i++) {
    const page = (from + i) % count;
    // A page that cannot be read has nothing to find.
    const text = await textOf(page).catch(() => '');
    if (signal.aborted) return false;
    onPage(page, findIn({ text }, query));
    if (performance.now() - last >= SLICE_MS) {
      await pause();
      if (signal.aborted) return false;
      last = performance.now();
    }
  }
  return !signal.aborted;
}
