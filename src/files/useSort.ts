import { useState } from 'react';
import type { SortKey } from '../db';

const STORAGE_KEY = 'sort';

export const SORT_LABELS: Record<SortKey, string> = {
  name: 'Name',
  edited: 'Edited',
  size: 'Size',
  kind: 'Kind',
};

function storedSort(): SortKey {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored && stored in SORT_LABELS) return stored as SortKey;
  } catch {
    // Storage blocked: use the default.
  }
  return 'name';
}

export function useSort() {
  const [sort, setSort] = useState(storedSort);
  const remember = (next: SortKey) => {
    setSort(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Not remembered; still applied.
    }
  };
  return [sort, remember] as const;
}
