import { useEffect, useState, type RefObject } from 'react';
import { findIn, fold, step } from '../pdf/find';
import type { DocViewHandle, Found } from './DocView';

/**
 * Find in the document on screen. Its text is read once, when something is first looked
 * for; the match looked at first is the first from where the reading stands.
 */
export function useDocFind(viewer: RefObject<DocViewHandle | null>, query: string) {
  const folded = fold(query).trim();
  const [results, setResults] = useState<(Found & { query: string }) | null>(null);

  useEffect(() => {
    const view = viewer.current;
    if (!folded || !view) return;
    let live = true;
    void view.index().then((index) => {
      if (!live) return;
      const hits = findIn(index, folded);
      const at = hits.length ? view.firstSeen(index, hits) : -1;
      setResults({ query: folded, index, hits, at });
    });
    return () => {
      live = false;
    };
  }, [viewer, folded]);

  const found = results?.query === folded && folded ? results : null;
  const go = (by: 1 | -1) =>
    found && setResults({ ...found, at: step(found.at, found.hits.length, by) });

  return {
    found,
    count: found?.hits.length ?? 0,
    index: found?.at ?? -1,
    scanning: !!folded && !found,
    next: () => go(1),
    previous: () => go(-1),
  };
}
