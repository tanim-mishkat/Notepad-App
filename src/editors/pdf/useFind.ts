import { useEffect, useMemo, useRef, useState } from 'react';
import type { PdfDocument } from './engine';
import { firstFrom, flatten, fold, indexPage, runFind, step, type Found, type Hit } from './find';

/** Time for typing to pause before the document is read for it. */
export const FIND_DELAY_MS = 150;

interface Results {
  query: string;
  /** Hits by page; a page not read yet has none. */
  pages: (Hit[] | undefined)[];
  /** The page reading began at: the first match from there on is the one to look at. */
  from: number;
  done: boolean;
}

const NONE: Results = { query: '', pages: [], from: 0, done: true };

/**
 * Find in the whole document, a page at a time, without holding the screen: results
 * come in as they are found, and a new query stops the search before it.
 */
export function useFind(doc: PdfDocument, query: string, pageNow: () => number) {
  const count = doc.info.pages.length;
  const folded = fold(query).trim();
  const [results, setResults] = useState<Results>(NONE);
  const [picked, setPicked] = useState<(Found & { query: string }) | null>(null);
  // Counts the times a match was asked for: the same one again is still brought into view.
  const [asked, setAsked] = useState(0);
  // Each page's text as it is matched, read once for as long as the document is open.
  const texts = useRef(new Map<number, string>());
  const fromPage = useRef(pageNow);
  useEffect(() => {
    fromPage.current = pageNow;
  });

  useEffect(() => {
    if (!folded) return;
    const controller = new AbortController();
    const pages: (Hit[] | undefined)[] = new Array(count);
    const from = fromPage.current();
    const show = (done: boolean) => setResults({ query: folded, pages: pages.slice(), from, done });
    const textOf = async (page: number) => {
      const known = texts.current.get(page);
      if (known !== undefined) return known;
      const { text } = indexPage(await doc.text(page));
      texts.current.set(page, text);
      return text;
    };
    const timer = setTimeout(() => {
      void runFind(
        count,
        textOf,
        folded,
        from,
        (page, hits) => {
          pages[page] = hits;
        },
        controller.signal,
        // What was found so far is shown at each pause.
        () =>
          new Promise((resolve) => {
            show(false);
            setTimeout(resolve);
          }),
      ).then((done) => done && show(true));
    }, FIND_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [doc, count, folded]);

  const mine = results.query === folded && !!folded;
  const pages = mine ? results.pages : NONE.pages;
  const found = useMemo(() => flatten(pages), [pages]);
  const chosen = picked?.query === folded ? picked : null;
  const index = chosen
    ? found.findIndex(({ page, hit }) => page === chosen.page && hit === chosen.hit)
    : firstFrom(found, results.from);
  const current = found[index] ?? null;
  const go = (by: 1 | -1) => {
    const next = found[step(index, found.length, by)];
    if (!next) return;
    setPicked({ ...next, query: folded });
    setAsked((count) => count + 1);
  };

  return {
    pages,
    count: found.length,
    index,
    current,
    asked,
    scanning: !!folded && !(mine && results.done),
    next: () => go(1),
    previous: () => go(-1),
  };
}
