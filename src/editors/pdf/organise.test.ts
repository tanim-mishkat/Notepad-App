import { describe, expect, it } from 'vitest';
import {
  initialPages,
  isUntouched,
  mergeRefs,
  organiseReducer,
  splitParts,
  toAssemble,
  type OrganiseAction,
  type OrganiseState,
} from './organise';

function random(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

const run = (state: OrganiseState, ...actions: OrganiseAction[]) =>
  actions.reduce(organiseReducer, state);
/** Pages as `source:page:rotate`, in order. */
const shape = (state: OrganiseState) =>
  state.pages.map(({ source, page, rotate }) => `${source}:${page}:${rotate}`);
const keysAt = (state: OrganiseState, ...positions: number[]) =>
  positions.map((at) => state.pages[at]!.key);

describe('organiseReducer', () => {
  const five = initialPages(5);

  it('moves pages, in their order, before a position', () => {
    const moved = run(five, { type: 'move', keys: [3, 0], to: 2 });
    expect(shape(moved)).toEqual(['0:1:0', '0:0:0', '0:3:0', '0:2:0', '0:4:0']);
    expect(shape(run(five, { type: 'move', keys: [0], to: 5 })).at(-1)).toBe('0:0:0');
  });

  it('nudges a selection as one block and stops at the ends', () => {
    const later = run(five, { type: 'nudge', keys: [1, 3], by: 1 });
    expect(shape(later).map((s) => s[2])).toEqual(['0', '2', '4', '1', '3']);
    const first = run(five, { type: 'nudge', keys: [0, 1], by: -1 });
    expect(first).toBe(five);
    expect(run(five, { type: 'nudge', keys: [3, 4], by: 1 })).toBe(five);
  });

  it('gathers a scattered selection at the end it cannot go past', () => {
    // Pages 1 and 3 moved earlier: nowhere to go, but they come together at the start.
    const earlier = run(five, { type: 'nudge', keys: [0, 2], by: -1 });
    expect(shape(earlier).map((s) => s[2])).toEqual(['0', '2', '1', '3', '4']);
    const later = run(five, { type: 'nudge', keys: [2, 4], by: 1 });
    expect(shape(later).map((s) => s[2])).toEqual(['0', '1', '3', '2', '4']);
  });

  it('turns pages a quarter at a time, back to where they were after four', () => {
    const once = run(five, { type: 'rotate', keys: [2] });
    expect(shape(once)[2]).toBe('0:2:90');
    const round = run(once, ...Array<OrganiseAction>(3).fill({ type: 'rotate', keys: [2] }));
    expect(isUntouched(round)).toBe(true);
  });

  it('deletes pages and drops them from the selection', () => {
    const state = run(
      five,
      { type: 'toggle', key: 1 },
      { type: 'toggle', key: 4 },
      { type: 'delete', keys: [1] },
    );
    expect(shape(state)).toHaveLength(4);
    expect([...state.selected]).toEqual([4]);
  });

  it('adds the pages of another file last, selected', () => {
    const state = run(five, { type: 'add', source: 1, count: 2 });
    expect(shape(state).slice(5)).toEqual(['1:0:0', '1:1:0']);
    expect([...state.selected]).toEqual(keysAt(state, 5, 6));
    expect(new Set(state.pages.map((slot) => slot.key)).size).toBe(7);
  });

  it('selects a range from the last page touched', () => {
    const state = run(five, { type: 'toggle', key: 1 }, { type: 'range', key: 3 });
    expect([...state.selected].sort()).toEqual([1, 2, 3]);
    expect(run(state, { type: 'clear' }).selected.size).toBe(0);
    expect(run(five, { type: 'selectAll' }).selected.size).toBe(5);
  });

  it('undoes one step at a time and resets as a step of its own', () => {
    const edited = run(
      five,
      { type: 'delete', keys: [0] },
      { type: 'rotate', keys: [1] },
      { type: 'move', keys: [4], to: 0 },
    );
    const reset = run(edited, { type: 'reset' });
    expect(isUntouched(reset)).toBe(true);
    expect(shape(run(reset, { type: 'undo' }))).toEqual(shape(edited));
    const back = run(edited, { type: 'undo' }, { type: 'undo' }, { type: 'undo' });
    expect(isUntouched(back)).toBe(true);
    expect(run(back, { type: 'undo' })).toBe(back);
  });

  it('returns the same state for a step that changes nothing', () => {
    expect(run(five, { type: 'move', keys: [0], to: 0 })).toBe(five);
    expect(run(five, { type: 'move', keys: [0], to: 1 })).toBe(five);
    expect(run(five, { type: 'delete', keys: [99] })).toBe(five);
    expect(run(five, { type: 'reset' })).toBe(five);
    expect(run(five, { type: 'add', source: 1, count: 0 })).toBe(five);
    expect(run(five, { type: 'clear' })).toBe(five);
  });

  it('matches a plain simulation over random steps', () => {
    const next = random(11);
    const pick = (n: number) => Math.floor(next() * n);
    for (let round = 0; round < 200; round++) {
      let state = initialPages(1 + pick(8));
      // The simulation: a list of labelled pages and its history, nothing shared.
      let model = state.pages.map((slot) => ({ ...slot }));
      const history: (typeof model)[] = [];
      const first = model.map((slot) => ({ ...slot }));
      const text = (pages: typeof model) =>
        JSON.stringify(pages.map(({ source, page, rotate }) => [source, page, rotate]));
      let sources = 1;
      let nextKey = model.length;
      const commit = (after: typeof model) => {
        const moved = after.map((s) => s.key).join() !== model.map((s) => s.key).join();
        if (!moved && text(after) === text(model)) return;
        history.push(model);
        model = after;
      };

      for (let stepNo = 0; stepNo < 25; stepNo++) {
        const some = model.filter(() => next() < 0.4).map((slot) => slot.key);
        const kind = pick(7);
        if (kind === 0) {
          const to = pick(model.length + 1);
          state = run(state, { type: 'move', keys: some, to });
          // Take them out, then put them back where the target has moved to.
          const before = model.slice(0, to).filter((slot) => !some.includes(slot.key)).length;
          const rest = model.filter((slot) => !some.includes(slot.key));
          const taken = model.filter((slot) => some.includes(slot.key));
          rest.splice(before, 0, ...taken);
          commit(rest);
        } else if (kind === 1) {
          state = run(state, { type: 'rotate', keys: some });
          commit(
            model.map((slot) =>
              some.includes(slot.key)
                ? { ...slot, rotate: ((slot.rotate + 90) % 360) as typeof slot.rotate }
                : slot,
            ),
          );
        } else if (kind === 2) {
          state = run(state, { type: 'delete', keys: some });
          commit(model.filter((slot) => !some.includes(slot.key)));
        } else if (kind === 3) {
          const count = 1 + pick(3);
          // A key is never given twice, even after an undo.
          const keyFrom = nextKey;
          nextKey += count;
          state = run(state, { type: 'add', source: sources, count });
          commit([
            ...model,
            ...Array.from({ length: count }, (_, page) => ({
              key: keyFrom + page,
              source: sources,
              page,
              rotate: 0 as const,
            })),
          ]);
          sources++;
        } else if (kind === 4) {
          state = run(state, { type: 'undo' });
          model = history.pop() ?? model;
        } else if (kind === 5) {
          state = run(state, { type: 'reset' });
          if (
            model.map((s) => s.key).join() + text(model) !==
            first.map((s) => s.key).join() + text(first)
          ) {
            history.push(model);
            model = first;
          }
        } else {
          const by = next() < 0.5 ? 1 : -1;
          state = run(state, { type: 'nudge', keys: some, by });
          const at = model.flatMap((slot, i) => (some.includes(slot.key) ? [i] : []));
          const to = by < 0 ? Math.max(0, at[0]! - 1) : Math.min(model.length, at.at(-1)! + 2);
          if (at.length) {
            const before = model.slice(0, to).filter((slot) => !some.includes(slot.key)).length;
            const rest = model.filter((slot) => !some.includes(slot.key));
            rest.splice(before, 0, ...model.filter((slot) => some.includes(slot.key)));
            commit(rest);
          }
        }
        expect(state.pages).toEqual(model);
        expect(state.past.length).toBe(history.length);
        expect([...state.selected].every((key) => model.some((slot) => slot.key === key))).toBe(
          true,
        );
      }
    }
  });
});

describe('toAssemble', () => {
  it('is the exact pages for the engine, with only the files still used', () => {
    const state = run(
      initialPages(3),
      { type: 'add', source: 1, count: 2 },
      { type: 'add', source: 2, count: 1 },
    );
    const keys = keysAt(state, 0, 1, 2, 3, 4, 5);
    const arranged = run(
      state,
      // The middle file's pages go; the last file's page comes first, turned.
      { type: 'delete', keys: [keys[3]!, keys[4]!] },
      { type: 'move', keys: [keys[5]!], to: 0 },
      { type: 'rotate', keys: [keys[5]!, keys[1]!] },
      { type: 'delete', keys: [keys[0]!] },
    );
    expect(toAssemble(arranged.pages)).toEqual({
      sources: [2, 0],
      pages: [
        { source: 0, page: 0, rotate: 90 },
        { source: 1, page: 1, rotate: 90 },
        { source: 1, page: 2 },
      ],
    });
  });

  it('asks for the file as it is when nothing changed', () => {
    expect(toAssemble(initialPages(2).pages)).toEqual({
      sources: [0],
      pages: [
        { source: 0, page: 0 },
        { source: 0, page: 1 },
      ],
    });
  });
});

describe('splitParts', () => {
  it('cuts into equal stretches, the last one shorter', () => {
    expect(splitParts(7, { type: 'every', size: 3 })).toEqual([
      [0, 2],
      [3, 5],
      [6, 6],
    ]);
    expect(splitParts(3, { type: 'each' })).toEqual([
      [0, 0],
      [1, 1],
      [2, 2],
    ]);
    expect(splitParts(4, { type: 'every', size: 10 })).toEqual([[0, 3]]);
  });

  it('makes nothing of a size that is not one', () => {
    expect(splitParts(4, { type: 'every', size: 0 })).toEqual([]);
    expect(splitParts(4, { type: 'every', size: NaN })).toEqual([]);
    expect(splitParts(0, { type: 'each' })).toEqual([]);
  });
});

describe('mergeRefs', () => {
  it('is every page of each file, in the order of the files', () => {
    expect(mergeRefs([2, 0, 1])).toEqual([
      { source: 0, page: 0 },
      { source: 0, page: 1 },
      { source: 2, page: 0 },
    ]);
  });
});
