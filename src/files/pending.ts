// Files whose open screen holds changes that are not saved yet. What is stored is still
// the file as it was, so nothing may hand that out as if it were the file as it is shown.
import { create } from 'zustand';

/** By item id: what is unsaved, in a few words. */
const usePendingStore = create<Record<string, string>>(() => ({}));

export function setPending(id: string, what: string | undefined) {
  usePendingStore.setState((all) => {
    if (all[id] === what) return all;
    const next = { ...all };
    if (what) next[id] = what;
    else delete next[id];
    return next;
  }, true);
}

/** What is unsaved of this item, if anything. */
export const usePending = (id: string | undefined): string | undefined =>
  usePendingStore((all) => (id ? all[id] : undefined));
