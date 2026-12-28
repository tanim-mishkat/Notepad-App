import { create } from 'zustand';
import type { Item } from '../db';
import type { Anchor } from '../ui/anchor';

export type SheetView = 'actions' | 'export' | 'rename' | 'move' | 'purge' | 'empty';

interface SheetOptions {
  /** Opens the actions as a menu here on desktop. */
  anchor?: Anchor;
  onDone?: () => void;
}

interface SheetState extends SheetOptions {
  open: boolean;
  view: SheetView;
  items: Item[];
  /** Increments on each open, so forms start fresh. */
  seq: number;
}

/** The one sheet for item actions. Its content is kept while it animates out. */
export const useItemSheet = create<SheetState>(() => ({
  open: false,
  view: 'actions',
  items: [],
  seq: 0,
}));

export const openSheet = (view: SheetView, items: Item[] = [], options: SheetOptions = {}) =>
  useItemSheet.setState(({ seq }) => ({
    open: true,
    view,
    items,
    anchor: options.anchor,
    onDone: options.onDone,
    seq: seq + 1,
  }));

export const closeSheet = () => useItemSheet.setState({ open: false });

/** True while the actions menu of this item, or its export list, is open. */
export const useActionsOpen = (id: string) =>
  useItemSheet(
    ({ open, view, items }) =>
      open && (view === 'actions' || view === 'export') && items[0]?.id === id,
  );
