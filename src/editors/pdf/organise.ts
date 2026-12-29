// The pages of a document being arranged: order, turns, what is gone and what was added
// from other files. Pure: no DOM, no engine.
import type { PageRef, Rotation } from './engine';

/** One page in the arrangement. `key` stays with it wherever it moves. */
export interface Slot {
  key: number;
  /** Which file it comes from: 0 is the document itself. */
  source: number;
  page: number;
  /** Added to the page's own rotation, clockwise. */
  rotate: Rotation;
}

export interface OrganiseState {
  pages: Slot[];
  selected: ReadonlySet<number>;
  /** Earlier arrangements, oldest first. */
  past: Slot[][];
  /** The document as it was opened. */
  first: Slot[];
  nextKey: number;
  /** Where a range selection starts from. */
  anchor?: number;
}

export type OrganiseAction =
  | { type: 'toggle'; key: number }
  | { type: 'range'; key: number }
  | { type: 'selectAll' }
  | { type: 'clear' }
  /** Puts `keys`, in their order, before what is now at `to` (the length puts them last). */
  | { type: 'move'; keys: number[]; to: number }
  | { type: 'nudge'; keys: number[]; by: 1 | -1 }
  | { type: 'rotate'; keys: number[] }
  | { type: 'delete'; keys: number[] }
  /** `count` pages of another file, put last. */
  | { type: 'add'; source: number; count: number }
  | { type: 'undo' }
  | { type: 'reset' };

const slots = (source: number, count: number, firstKey: number): Slot[] =>
  Array.from({ length: count }, (_, page) => ({ key: firstKey + page, source, page, rotate: 0 }));

export function initialPages(count: number): OrganiseState {
  const first = slots(0, count, 0);
  return { pages: first, selected: new Set(), past: [], first, nextKey: count };
}

const same = (a: Slot[], b: Slot[]) =>
  a.length === b.length &&
  a.every(
    (slot, i) =>
      slot.source === b[i]!.source && slot.page === b[i]!.page && slot.rotate === b[i]!.rotate,
  );

/** Nothing changed: the result would be the document itself. */
export const isUntouched = ({ pages, first }: OrganiseState) => same(pages, first);

function moved(pages: Slot[], keys: number[], to: number): Slot[] {
  const taken = new Set(keys);
  const stay = (slot: Slot) => !taken.has(slot.key);
  return [
    ...pages.slice(0, to).filter(stay),
    ...pages.filter((slot) => taken.has(slot.key)),
    ...pages.slice(to).filter(stay),
  ];
}

function arrange(pages: Slot[], action: OrganiseAction): Slot[] {
  switch (action.type) {
    case 'move':
      return moved(pages, action.keys, Math.min(pages.length, Math.max(0, action.to)));
    case 'nudge': {
      const taken = new Set(action.keys);
      const at = pages.flatMap((slot, i) => (taken.has(slot.key) ? [i] : []));
      if (!at.length) return pages;
      // As one block, one place past its nearer end; at the end itself, only gathered there.
      const to = action.by < 0 ? Math.max(0, at[0]! - 1) : Math.min(pages.length, at.at(-1)! + 2);
      return moved(pages, action.keys, to);
    }
    case 'rotate': {
      const taken = new Set(action.keys);
      return pages.map((slot) =>
        taken.has(slot.key) ? { ...slot, rotate: ((slot.rotate + 90) % 360) as Rotation } : slot,
      );
    }
    case 'delete': {
      const taken = new Set(action.keys);
      return pages.filter((slot) => !taken.has(slot.key));
    }
    default:
      return pages;
  }
}

const unchanged = (a: Slot[], b: Slot[]) =>
  same(a, b) && a.every((slot, i) => slot.key === b[i]!.key);

/** A step that changes nothing returns the state it was given. */
export function organiseReducer(state: OrganiseState, action: OrganiseAction): OrganiseState {
  const { pages, selected, past, first } = state;
  const select = (keys: Iterable<number>, anchor = state.anchor): OrganiseState => {
    const next = new Set(keys);
    const equal = next.size === selected.size && [...next].every((key) => selected.has(key));
    return equal && anchor === state.anchor ? state : { ...state, selected: next, anchor };
  };
  const keep = (next: Slot[]) =>
    new Set(next.map((slot) => slot.key).filter((k) => selected.has(k)));

  switch (action.type) {
    case 'toggle': {
      const next = new Set(selected);
      if (!next.delete(action.key)) next.add(action.key);
      return select(next, action.key);
    }
    case 'range': {
      const from = pages.findIndex((slot) => slot.key === (state.anchor ?? action.key));
      const to = pages.findIndex((slot) => slot.key === action.key);
      if (to < 0) return state;
      const [low, high] = from < 0 ? [to, to] : [Math.min(from, to), Math.max(from, to)];
      return select([...selected, ...pages.slice(low, high + 1).map((slot) => slot.key)]);
    }
    case 'selectAll':
      return select(pages.map((slot) => slot.key));
    case 'clear':
      return select([], undefined);
    case 'add': {
      if (action.count < 1) return state;
      const added = slots(action.source, action.count, state.nextKey);
      return {
        ...state,
        pages: [...pages, ...added],
        // Selected, to be moved into place together.
        selected: new Set(added.map((slot) => slot.key)),
        past: [...past, pages],
        nextKey: state.nextKey + action.count,
        anchor: undefined,
      };
    }
    case 'undo': {
      const before = past.at(-1);
      if (!before) return state;
      return { ...state, pages: before, selected: keep(before), past: past.slice(0, -1) };
    }
    case 'reset':
      if (unchanged(pages, first)) return state;
      return { ...state, pages: first, selected: keep(first), past: [...past, pages] };
    default: {
      const next = arrange(pages, action);
      if (next === pages || unchanged(next, pages)) return state;
      return { ...state, pages: next, selected: keep(next), past: [...past, pages] };
    }
  }
}

/** What to ask the engine for: the files that are still used, and the pages out of them. */
export function toAssemble(pages: Slot[]): { sources: number[]; pages: PageRef[] } {
  const sources: number[] = [];
  const refs = pages.map(({ source, page, rotate }) => {
    let at = sources.indexOf(source);
    if (at < 0) at = sources.push(source) - 1;
    return rotate ? { source: at, page, rotate } : { source: at, page };
  });
  return { sources, pages: refs };
}

export type Split = { type: 'every'; size: number } | { type: 'each' };

/** Stretches of positions, first and last, that a split into equal parts makes. */
export function splitParts(count: number, split: Split): [number, number][] {
  const size = split.type === 'each' ? 1 : Math.floor(split.size);
  if (!(size >= 1) || count < 1) return [];
  const parts: [number, number][] = [];
  for (let from = 0; from < count; from += size)
    parts.push([from, Math.min(count, from + size) - 1]);
  return parts;
}

/** Every page of each file, one file after another: what a plain merge asks for. */
export const mergeRefs = (counts: number[]): PageRef[] =>
  counts.flatMap((count, source) => Array.from({ length: count }, (_, page) => ({ source, page })));
