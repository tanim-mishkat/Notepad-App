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

// Letters that read the same: the Arabic ones a font may give for those a reader types
// (heh, yeh twice, kaf), and the sigma that ends a Greek word.
const SAME: Record<string, string> = {
  '\u06be': '\u0647',
  '\u06cc': '\u064a',
  '\u0649': '\u064a',
  '\u06a9': '\u0643',
  ς: 'σ',
};

/**
 * Without case, accents or ligatures, without what only stretches or breaks a word (the
 * Arabic tatweel, the soft hyphen), and with any white space as one space.
 */
export function fold(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[\p{M}\u0640\u00ad]/gu, '')
    .toLowerCase()
    .replace(/[\u06be\u06cc\u0649\u06a9ς]/g, (letter) => SAME[letter]!)
    .replace(/\s+/g, ' ');
}

/**
 * Stands in a page's text where a line's end broke a word at a hyphen, which may be the
 * line's ("exam-", "ple") or the word's own ("well-", "known"): read as nothing, or as the
 * hyphen. Folding leaves none of it anywhere else.
 */
const BREAK = '\u00ad';

/** A word broken at a line's end: a letter and a hyphen, then a small letter on the next. */
const brokenWord = (before: string, after: string) =>
  /\p{L}[-\u2010]$/u.test(before) && /^\p{Ll}/u.test(after);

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
    const before = items[index - 1];
    const gap = before && separator(before, item);
    if (gap === '\n' && brokenWord(before!.text, item.text)) {
      // The halves are one word, and the hyphen is no part of what is marked.
      text = text.slice(0, -1) + BREAK;
      run[run.length - 1] = -1;
    } else if (gap) push(' ', -1, 0, 0);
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

/** Where `query` stands in `text`, none overlapping another. */
function places(text: string, query: string): number[] {
  const found: number[] = [];
  for (let at = text.indexOf(query); at >= 0; at = text.indexOf(query, at + query.length)) {
    found.push(at);
  }
  return found;
}

/** Every place the folded `query` stands in the page, none overlapping another. */
export function findIn({ text }: Pick<PageIndex, 'text'>, query: string): Hit[] {
  if (!query) return [];
  const whole = (start: number) => ({ start, end: start + query.length });
  if (!text.includes(BREAK)) return places(text, query).map(whole);
  // Words broken at a line's end are read both ways: without their hyphen, and with it.
  const kept: number[] = [];
  for (let at = 0; at < text.length; at++) if (text[at] !== BREAK) kept.push(at);
  const joined = places(text.replaceAll(BREAK, ''), query).map((at) => ({
    start: kept[at]!,
    end: kept[at + query.length - 1]! + 1,
  }));
  const hyphened = query.includes('-') ? places(text.replaceAll(BREAK, '-'), query).map(whole) : [];
  const hits = [...joined, ...hyphened].sort((a, b) => a.start - b.start);
  return hits.filter((hit, i) => !i || hit.start >= hits[i - 1]!.end);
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
