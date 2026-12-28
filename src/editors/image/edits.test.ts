import { describe, expect, it } from 'vitest';
import {
  cropInView,
  dragRect,
  editReducer,
  fitBox,
  initialEdits,
  isUntouched,
  naturalSize,
  previewMatrix,
  ratioRect,
  scaledSize,
  toSource,
  toView,
  viewSize,
  wholeRect,
  withinSide,
  type EditAction,
  type Rect,
} from './edits';
import { outputSize, type Edits } from './engine';

const SOURCE = { width: 400, height: 300 };
const SOURCE_LARGE = { width: 3000, height: 2000 };
const run = (...actions: EditAction[]) => actions.reduce(editReducer, initialEdits(SOURCE));
const rotate: EditAction = { type: 'rotate' };
const flip = (axis: 'h' | 'v'): EditAction => ({ type: 'flip', axis });
const crop = (x: number, y: number, width: number, height: number): EditAction => ({
  type: 'crop',
  rect: { x, y, width, height },
});
const resize = (x: number, y = x): EditAction => ({ type: 'resize', scale: { x, y } });

/** Where the engine puts a source point: crop, turn clockwise, then flip. */
function engineMaps([x, y]: [number, number], source = SOURCE, edits: Edits = {}) {
  const c = edits.crop ?? { x: 0, y: 0, ...source };
  let point = [x - c.x, y - c.y];
  let size = [c.width, c.height];
  for (let turns = (edits.rotate ?? 0) / 90; turns > 0; turns--) {
    point = [size[1]! - point[1]!, point[0]!];
    size = [size[1]!, size[0]!];
  }
  if (edits.flipH) point[0] = size[0]! - point[0]!;
  if (edits.flipV) point[1] = size[1]! - point[1]!;
  return point;
}

describe('editReducer', () => {
  it('starts with nothing to undo', () => {
    const state = run();
    expect(state).toEqual({ source: SOURCE, edits: {}, past: [] });
    expect(editReducer(state, { type: 'undo' })).toBe(state);
    expect(editReducer(state, { type: 'reset' })).toBe(state);
  });

  it('turns a quarter at a time and comes back round', () => {
    expect(run(rotate).edits).toEqual({ rotate: 90 });
    expect(run(rotate, rotate, rotate).edits).toEqual({ rotate: 270 });
    expect(run(rotate, rotate, rotate, rotate).edits).toEqual({});
  });

  it('flips what is seen, also after a turn', () => {
    expect(run(flip('h')).edits).toEqual({ flipH: true });
    expect(run(flip('h'), flip('h')).edits).toEqual({});
    // Seen: flipped left to right, then turned. For the engine, which turns first: top to bottom.
    expect(run(flip('h'), rotate).edits).toEqual({ rotate: 90, flipV: true });
    expect(run(rotate, flip('h')).edits).toEqual({ rotate: 90, flipH: true });
  });

  it('moves every corner where the steps on screen moved it', () => {
    // Each step acts on the picture as it then is: its own size, its own axes.
    const seen = (point: number[], size: number[], action: EditAction) => {
      if (action.type === 'rotate')
        return [
          [size[1]! - point[1]!, point[0]!],
          [size[1]!, size[0]!],
        ];
      if (action.type !== 'flip') throw new Error('not a step');
      return action.axis === 'h'
        ? [[size[0]! - point[0]!, point[1]!], size]
        : [[point[0]!, size[1]! - point[1]!], size];
    };
    const steps = [rotate, flip('h'), rotate, flip('v'), flip('h'), rotate, rotate, flip('v')];
    for (let length = 1; length <= steps.length; length++) {
      const taken = steps.slice(0, length);
      const { edits } = run(...taken);
      for (const corner of [
        [0, 0],
        [400, 0],
        [400, 300],
        [0, 300],
      ] as [number, number][]) {
        let point: number[] = corner;
        let size = [400, 300];
        for (const step of taken) [point, size] = seen(point, size, step) as [number[], number[]];
        expect(engineMaps(corner, SOURCE, edits)).toEqual(point);
      }
    }
  });

  it('keeps a crop in source pixels, whole and inside the picture', () => {
    expect(run(crop(10.4, 20.6, 100.2, 50)).edits).toEqual({
      crop: { x: 10, y: 21, width: 101, height: 50 },
    });
    expect(run(crop(-5, -5, 1000, 1000)).edits).toEqual({});
    expect(run(crop(399.8, 299.9, 5, 5)).edits.crop).toEqual({
      x: 399,
      y: 299,
      width: 1,
      height: 1,
    });
    // Whatever is asked for, the engine accepts it.
    for (const rect of [crop(399.8, 0, 0.1, 300), crop(0, 0, 0.2, 0.2), crop(250, 250, 500, 500)]) {
      expect(() => outputSize(SOURCE, run(rect).edits)).not.toThrow();
    }
  });

  it('drops a resize that changes nothing, and turns one with the picture', () => {
    expect(run(resize(1))).toEqual(initialEdits(SOURCE));
    const resized = run(resize(0.5), rotate);
    expect(resized.edits).toEqual({ rotate: 90, resize: { width: 150, height: 200 } });
    expect(outputSize(SOURCE, resized.edits)).toEqual({ width: 150, height: 200 });
    // A stretch turns with it.
    expect(run(resize(0.5, 1), rotate).edits.resize).toEqual({ width: 300, height: 200 });
  });

  it('keeps the scale of a resized picture when it is cropped', () => {
    const state = run(resize(0.5), crop(0, 0, 100, 300));
    expect(state.edits).toEqual({
      crop: { x: 0, y: 0, width: 100, height: 300 },
      resize: { width: 50, height: 150 },
    });
    // Back to the whole picture at that scale.
    expect(editReducer(state, crop(0, 0, 400, 300)).edits).toEqual({
      resize: { width: 200, height: 150 },
    });
  });

  it('does not wear a resize down by cropping to a strip and back', () => {
    const photo = { width: 4032, height: 3024 };
    const start = editReducer(initialEdits(photo), resize(800 / 4032));
    expect(start.edits.resize).toEqual({ width: 800, height: 600 });
    // A strip one output pixel high would round the height away for good.
    const strip = editReducer(start, {
      type: 'crop',
      rect: { x: 0, y: 0, width: 4032, height: 3 },
    });
    expect(strip.edits.resize).toEqual({ width: 800, height: 1 });
    const back = editReducer(strip, { type: 'crop', rect: { x: 0, y: 0, ...photo } });
    expect(back.edits).toEqual({ resize: { width: 800, height: 600 } });
    // Turned four times and undone, it is the same resize still.
    const turned = [rotate, rotate, rotate, rotate].reduce(editReducer, back);
    expect(turned.edits).toEqual(back.edits);
    expect(editReducer(turned, { type: 'undo' }).edits.resize).toEqual({ width: 600, height: 800 });
  });

  it('knows a picture that is itself again, with steps behind it or none', () => {
    expect(isUntouched(run())).toBe(true);
    const round = run(rotate, rotate, rotate, rotate);
    expect(round.past).toHaveLength(4);
    expect(isUntouched(round)).toBe(true);
    // Nothing to reset, so resetting is not a step.
    expect(editReducer(round, { type: 'reset' })).toBe(round);
    expect(isUntouched(run(rotate))).toBe(false);
    expect(isUntouched(run(resize(0.25)))).toBe(false);
    // A crop of everything is no crop.
    const state = run(rotate);
    expect(editReducer(state, crop(0, 0, 400, 300))).toBe(state);
  });

  it('undoes one step at a time and resets in one, which can be undone', () => {
    const state = run(rotate, flip('v'), crop(0, 0, 200, 300));
    expect(state.past).toHaveLength(3);
    const undone = editReducer(state, { type: 'undo' });
    expect(undone.edits).toEqual({ rotate: 90, flipV: true });
    expect(undone.past).toHaveLength(2);

    const reset = editReducer(state, { type: 'reset' });
    expect(reset.edits).toEqual({});
    expect(editReducer(reset, { type: 'undo' }).edits).toEqual(state.edits);
  });

  it('does not count a step that changes nothing', () => {
    const state = run(crop(0, 0, 200, 300));
    expect(editReducer(state, crop(0, 0, 200, 300))).toBe(state);
  });
});

describe('view geometry', () => {
  const orientations: Edits[] = [0, 90, 180, 270].flatMap((turn) =>
    [false, true].flatMap((flipH) =>
      [false, true].map((flipV) => ({ rotate: turn as Edits['rotate'], flipH, flipV })),
    ),
  );
  const rect: Rect = { x: 30, y: 50, width: 120, height: 70 };

  it.each(orientations)('maps a rectangle as the engine does (%o)', (edits) => {
    const view = toView(rect, SOURCE, edits);
    const corners = [
      engineMaps([rect.x, rect.y], SOURCE, edits),
      engineMaps([rect.x + rect.width, rect.y + rect.height], SOURCE, edits),
    ];
    expect([view.x, view.y]).toEqual([
      Math.min(corners[0]![0]!, corners[1]![0]!),
      Math.min(corners[0]![1]!, corners[1]![1]!),
    ]);
    expect([view.width, view.height]).toEqual([
      Math.abs(corners[0]![0]! - corners[1]![0]!),
      Math.abs(corners[0]![1]! - corners[1]![1]!),
    ]);
    expect(toSource(view, SOURCE, edits)).toEqual(rect);
  });

  it('shows the whole view without a crop, turned with the picture', () => {
    expect(viewSize(SOURCE, { rotate: 90 })).toEqual({ width: 300, height: 400 });
    expect(cropInView(SOURCE, { rotate: 90 })).toEqual({ x: 0, y: 0, width: 300, height: 400 });
    expect(cropInView(SOURCE, { crop: rect, rotate: 180 })).toEqual({
      x: 250,
      y: 180,
      width: 120,
      height: 70,
    });
  });

  it('gives the size before a resize', () => {
    const edits: Edits = { crop: rect, rotate: 90, resize: { width: 7, height: 12 } };
    expect(naturalSize(SOURCE, edits)).toEqual({ width: 70, height: 120 });
  });
});

describe('sizes', () => {
  it('scales by a factor, never to nothing', () => {
    expect(scaledSize(SOURCE, 0.5)).toEqual({ width: 200, height: 150 });
    expect(scaledSize({ width: 1, height: 1 }, 0.25)).toEqual({ width: 1, height: 1 });
    expect(scaledSize(SOURCE, { x: 0.75, y: 1 })).toEqual({ width: 300, height: 300 });
    // A quarter of an odd size is one scale, however its sides round.
    expect(scaledSize({ width: 406, height: 421 }, 0.25)).toEqual({ width: 102, height: 105 });
  });

  it('reduces to a long side and never enlarges', () => {
    expect(withinSide({ width: 4000, height: 3000 }, 1920)).toEqual({ width: 1920, height: 1440 });
    expect(withinSide({ width: 3000, height: 4000 }, 1920)).toEqual({ width: 1440, height: 1920 });
    expect(withinSide(SOURCE, 1920)).toEqual(SOURCE);
  });

  it('fits a picture to the stage', () => {
    const stage = { width: 390, height: 600 };
    expect(fitBox({ width: 4000, height: 3000 }, stage)).toEqual({
      width: 390,
      height: 292.5,
      enlarged: false,
    });
    // Smaller pictures are shown as they are.
    expect(fitBox({ width: 200, height: 100 }, stage)).toMatchObject({ width: 200, height: 100 });
    // One pixel can still be seen, and so can a line.
    expect(fitBox({ width: 1, height: 1 }, stage)).toEqual({
      width: 64,
      height: 64,
      enlarged: true,
    });
    expect(fitBox({ width: 8000, height: 1 }, stage)).toMatchObject({ width: 390, height: 8 });
    expect(fitBox(SOURCE, { width: 0, height: 0 })).toMatchObject({ width: 0, height: 0 });
  });
});

describe('dragRect', () => {
  const bounds = SOURCE;
  const start: Rect = { x: 100, y: 100, width: 200, height: 100 };

  it('moves inside the picture', () => {
    expect(dragRect(start, 'move', 30, -20, bounds)).toEqual({ ...start, x: 130, y: 80 });
    expect(dragRect(start, 'move', 999, 999, bounds)).toEqual({ ...start, x: 200, y: 200 });
    expect(dragRect(start, 'move', -999, -999, bounds)).toEqual({ ...start, x: 0, y: 0 });
  });

  it('moves one edge or two, stopping at the picture and at the smallest size', () => {
    expect(dragRect(start, 'e', 50, 999, bounds)).toEqual({ ...start, width: 250 });
    expect(dragRect(start, 'nw', -40, -30, bounds)).toEqual({
      x: 60,
      y: 70,
      width: 240,
      height: 130,
    });
    expect(dragRect(start, 'se', 999, 999, bounds)).toEqual({ ...start, width: 300, height: 200 });
    expect(dragRect(start, 'w', 999, 0, bounds, undefined, 24)).toEqual({
      ...start,
      x: 276,
      width: 24,
    });
  });

  it('keeps a fixed shape from a corner, against the opposite one', () => {
    const square = dragRect(start, 'se', 100, 10, bounds, 1);
    expect(square).toEqual({ x: 100, y: 100, width: 200, height: 200 });
    const pulled = dragRect({ ...start, height: 200 }, 'nw', -500, -500, bounds, 1);
    expect(pulled).toEqual({ x: 0, y: 0, width: 300, height: 300 });
  });

  it('keeps a fixed shape from an edge, around the middle of the other axis', () => {
    const wide = dragRect(start, 'e', 40, 0, bounds, 2);
    expect(wide).toEqual({ x: 100, y: 90, width: 240, height: 120 });
    // The top and bottom of the picture stop it.
    const stopped = dragRect({ x: 0, y: 0, width: 100, height: 50 }, 'e', 300, 0, bounds, 2);
    expect(stopped).toEqual({ x: 0, y: 0, width: 100, height: 50 });
  });

  it('never leaves the picture, whatever the handle and shape', () => {
    for (const handle of ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se', 'move'] as const) {
      for (const ratio of [undefined, 1, 4 / 3, 9 / 16]) {
        for (const [dx, dy] of [
          [-999, -999],
          [999, 999],
          [37, -61],
        ]) {
          const first = ratio ? ratioRect(start, ratio, bounds) : start;
          const rect = dragRect(first, handle, dx!, dy!, bounds, ratio, 24);
          expect(rect.x).toBeGreaterThanOrEqual(-1e-9);
          expect(rect.y).toBeGreaterThanOrEqual(-1e-9);
          expect(rect.x + rect.width).toBeLessThanOrEqual(bounds.width + 1e-9);
          expect(rect.y + rect.height).toBeLessThanOrEqual(bounds.height + 1e-9);
          expect(rect.width).toBeGreaterThan(0);
          if (ratio) expect(rect.width / rect.height).toBeCloseTo(ratio);
        }
      }
    }
  });
});

describe('wholeRect', () => {
  it('keeps the shape exact in whole pixels, inside the picture', () => {
    // Each side rounded on its own would give 1307 by 1308.
    expect(wholeRect({ x: 10.4, y: 0.2, width: 1307.4, height: 1307.6 }, 1, SOURCE_LARGE)).toEqual({
      x: 10,
      y: 0,
      width: 1307,
      height: 1307,
    });
    expect(wholeRect({ x: 0, y: 0, width: 3000, height: 1687.5 }, 16 / 9, SOURCE_LARGE)).toEqual({
      x: 0,
      y: 0,
      width: 3000,
      height: 1688,
    });
    // Rounding up may not push it over the edge.
    expect(wholeRect({ x: 0.6, y: 0, width: 299.6, height: 299.6 }, 1, SOURCE)).toEqual({
      x: 1,
      y: 0,
      width: 300,
      height: 300,
    });
    expect(wholeRect({ x: 399.7, y: 299.7, width: 0.2, height: 0.2 }, 1, SOURCE)).toEqual({
      x: 399,
      y: 299,
      width: 1,
      height: 1,
    });
  });

  it('leaves a free crop to the reducer', () => {
    const rect = { x: 1.5, y: 2.5, width: 10.2, height: 7.7 };
    expect(wholeRect(rect, undefined, SOURCE)).toBe(rect);
  });
});

describe('ratioRect', () => {
  it('is the largest of its shape, centred on the crop and inside the picture', () => {
    const whole = { x: 0, y: 0, ...SOURCE };
    expect(ratioRect(whole, 1, SOURCE)).toEqual({ x: 50, y: 0, width: 300, height: 300 });
    expect(ratioRect(whole, 16 / 9, SOURCE)).toEqual({ x: 0, y: 37.5, width: 400, height: 225 });
    expect(ratioRect({ x: 0, y: 0, width: 10, height: 10 }, 1, SOURCE).x).toBe(0);
    expect(ratioRect(whole, 4 / 3, SOURCE)).toEqual(whole);
  });
});

describe('previewMatrix', () => {
  /** A picture as rows of numbered pixels. */
  const grid = ({ width, height }: { width: number; height: number }) =>
    Array.from({ length: height }, (_, y) =>
      Array.from({ length: width }, (_, x) => y * width + x),
    );
  const turnCw = (rows: number[][]) => rows[0]!.map((_, x) => rows.map((row) => row[x]!).reverse());

  /** What the engine writes: cut, turned clockwise, then flipped. Rows of arrays, no matrices. */
  function written(source: { width: number; height: number }, edits: Edits) {
    const c = edits.crop ?? { x: 0, y: 0, ...source };
    let rows = grid(source)
      .slice(c.y, c.y + c.height)
      .map((row) => row.slice(c.x, c.x + c.width));
    for (let turns = (edits.rotate ?? 0) / 90; turns > 0; turns--) rows = turnCw(rows);
    if (edits.flipH) rows = rows.map((row) => [...row].reverse());
    if (edits.flipV) rows = [...rows].reverse();
    return rows;
  }

  /** What the screen shows: each source pixel put where the matrix sends its middle. */
  function shown(source: { width: number; height: number }, edits: Edits, zoom = { x: 1, y: 1 }) {
    const out = naturalSize(source, edits);
    const box = { width: out.width * zoom.x, height: out.height * zoom.y };
    const [a, b, c, d, e, f] = previewMatrix(source, edits, box);
    const rows = Array.from({ length: out.height }, () => new Array<number>(out.width).fill(-1));
    grid(source).forEach((row, y) =>
      row.forEach((label, x) => {
        const col = Math.floor((a * (x + 0.5) + c * (y + 0.5) + e) / zoom.x);
        const line = Math.floor((b * (x + 0.5) + d * (y + 0.5) + f) / zoom.y);
        if (rows[line]?.[col] !== undefined) rows[line]![col] = label;
      }),
    );
    return rows;
  }

  const TINY = { width: 5, height: 3 };
  const TURNS = [undefined, 90, 180, 270] as const;
  const CROPS = [
    undefined,
    { x: 1, y: 1, width: 3, height: 2 },
    { x: 3, y: 0, width: 2, height: 3 },
  ];

  it('puts every pixel where the engine writes it, for every turn, flip and crop', () => {
    for (const rotate of TURNS) {
      for (const flipH of [false, true]) {
        for (const flipV of [false, true]) {
          for (const cut of CROPS) {
            const edits: Edits = { crop: cut, rotate, flipH, flipV };
            expect(shown(TINY, edits), JSON.stringify(edits)).toEqual(written(TINY, edits));
          }
        }
      }
    }
  });

  it('turns before it flips: the other order is another picture', () => {
    const edits: Edits = { rotate: 90, flipH: true };
    expect(shown(TINY, edits)).toEqual(written(TINY, edits));
    // Flipped first and then turned, which is what a wrong preview would draw.
    const flippedFirst = turnCw(grid(TINY).map((row) => [...row].reverse()));
    expect(shown(TINY, edits)).not.toEqual(flippedFirst);
  });

  it('shows the part that is cut, not the same size from the corner', () => {
    const edits: Edits = { crop: { x: 2, y: 1, width: 2, height: 2 } };
    expect(shown(TINY, edits)).toEqual([
      [7, 8],
      [12, 13],
    ]);
  });

  it('stretches to the box on each side alone, as a resize does', () => {
    // 5 × 3 into 10 × 9: twice as wide, three times as high, nothing left over or cut off.
    const edits: Edits = { rotate: 270, flipV: true };
    expect(shown(TINY, edits, { x: 2, y: 3 })).toEqual(written(TINY, edits));
    const size = outputSize({ width: 400, height: 200 }, { resize: { width: 300, height: 300 } });
    expect(previewMatrix({ width: 400, height: 200 }, {}, size)).toEqual([0.75, 0, 0, 1.5, 0, 0]);
  });
});
