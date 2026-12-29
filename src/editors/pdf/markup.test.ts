import { describe, expect, it } from 'vitest';
import type { Mark } from './engine';
import {
  boundsOf,
  colourOf,
  handlesOf,
  HIGHLIGHT_INKS,
  highlightOf,
  inkOf,
  isSignature,
  markupReducer,
  moved,
  nameOf,
  noMarks,
  pagePoint,
  PEN_INKS,
  placeBox,
  reach,
  recoloured,
  resized,
  shapeOf,
  stampOf,
  step,
  STROKE_WIDTHS,
  TEXT_SIZES,
  tiny,
  toMarks,
  trimmed,
  weighted,
  weightOf,
  withMarks,
  within,
  type MarkupAction,
  type MarkupState,
  type Point,
} from './markup';

const PAGE = { width: 600, height: 800 };
const text: Mark = { type: 'text', page: 0, x: 50, y: 60, text: 'Hi', size: 12, color: '#111111' };
const rect: Mark = {
  type: 'shape',
  page: 0,
  shape: 'rect',
  x: 100,
  y: 200,
  width: 80,
  height: 40,
  stroke: '#d92d20',
  strokeWidth: 2,
};
const line: Mark = { ...rect, shape: 'line', width: -60, height: 30 };
const ink: Mark = {
  type: 'ink',
  page: 0,
  points: [
    [
      [100, 100],
      [140, 120],
    ],
    [[120, 110]],
  ],
  width: 4,
  color: '#111111',
};
const highlight: Mark = {
  type: 'highlight',
  page: 0,
  rects: [{ x: 10, y: 20, width: 100, height: 12 }],
  color: '#ffe866',
};
const image: Mark = {
  type: 'image',
  page: 1,
  x: 10,
  y: 10,
  width: 200,
  height: 100,
  image: new Blob(),
};

const run = (actions: MarkupAction[], from: MarkupState = noMarks) =>
  actions.reduce(markupReducer, from);

describe('inks', () => {
  it('are colours the engine can write', () => {
    for (const { name, value } of [...PEN_INKS, ...HIGHLIGHT_INKS]) {
      expect(name).toMatch(/^[A-Z][a-z]+$/);
      expect(value).toMatch(/^#[\da-f]{6}$/);
    }
    expect(PEN_INKS.map((ink) => ink.name)).toEqual(['Black', 'Red', 'Blue', 'Green']);
    expect(HIGHLIGHT_INKS.map((ink) => ink.name)).toEqual(['Yellow', 'Green', 'Pink']);
  });
});

describe('marking up', () => {
  it('numbers the marks as they are added, and selects only when asked', () => {
    const state = run([
      { type: 'add', mark: text },
      { type: 'add', mark: rect, select: true },
    ]);
    expect(state.marks.map((mark) => [mark.id, mark.type])).toEqual([
      [1, 'text'],
      [2, 'shape'],
    ]);
    expect(state.selected).toBe(2);
    expect(run([{ type: 'add', mark: text }]).selected).toBeUndefined();
    expect(state.next).toBe(3);
  });

  it('undoes and redoes every step, one at a time', () => {
    const state = run([
      { type: 'add', mark: text },
      { type: 'add', mark: rect },
      { type: 'change', id: 1, mark: { ...text, text: 'Hello' } },
      { type: 'remove', id: 2 },
    ]);
    expect(state.marks).toEqual([{ ...text, text: 'Hello', id: 1 }]);
    const back = (n: number) => run(Array(n).fill({ type: 'undo' }), state);
    expect(back(1).marks.map((mark) => mark.id)).toEqual([1, 2]);
    expect(back(2).marks[0]).toMatchObject({ text: 'Hi' });
    expect(back(3).marks.map((mark) => mark.id)).toEqual([1]);
    expect(back(4).marks).toEqual([]);
    // Nothing is left to undo.
    const none = back(4);
    expect(markupReducer(none, { type: 'undo' })).toBe(none);
    const again = run(Array(4).fill({ type: 'redo' }), none);
    expect(again.marks).toEqual(state.marks);
    expect(run([{ type: 'redo' }], again)).toBe(again);
    expect(back(2).future).toHaveLength(2);
  });

  it('forgets what was undone once something else is done', () => {
    const state = run([
      { type: 'add', mark: text },
      { type: 'undo' },
      { type: 'add', mark: rect },
      { type: 'redo' },
    ]);
    expect(state.marks.map((mark) => mark.type)).toEqual(['shape']);
    expect(state.future).toEqual([]);
  });

  it('makes no step of what changes nothing', () => {
    const state = run([{ type: 'add', mark: text }]);
    expect(markupReducer(state, { type: 'change', id: 1, mark: { ...text } })).toBe(state);
    expect(markupReducer(state, { type: 'change', id: 9, mark: rect })).toBe(state);
    expect(markupReducer(state, { type: 'remove', id: 9 })).toBe(state);
    expect(markupReducer(state, { type: 'select', id: 9 })).toBe(state);
    expect(markupReducer(state, { type: 'select' })).toBe(state);
    expect(markupReducer(state, { type: 'undo' }).past).toEqual([]);
  });

  it('keeps the selection for as long as its mark is there', () => {
    const made = run([
      { type: 'add', mark: text, select: true },
      { type: 'add', mark: rect },
      { type: 'change', id: 1, mark: { ...text, size: 24 } },
    ]);
    expect(made.selected).toBeUndefined();
    const chosen = run([{ type: 'select', id: 2 }], made);
    expect(run([{ type: 'change', id: 2, mark: { ...rect, x: 5 } }], chosen).selected).toBe(2);
    expect(run([{ type: 'remove', id: 1 }], chosen).selected).toBe(2);
    expect(run([{ type: 'remove', id: 2 }], chosen).selected).toBeUndefined();
    // Undone past where it was made, it is not selected any more.
    expect(run([{ type: 'undo' }, { type: 'undo' }], chosen).selected).toBeUndefined();
    expect(run([{ type: 'undo' }], chosen).selected).toBe(2);
  });

  it('goes back over a hundred steps and no more', () => {
    const many = run(Array.from({ length: 130 }, () => ({ type: 'add', mark: text }) as const));
    expect(many.past).toHaveLength(100);
    expect(many.marks).toHaveLength(130);
  });

  it('starts over, and again from marks that were left', () => {
    expect(run([{ type: 'add', mark: text }, { type: 'reset' }])).toBe(noMarks);
    const left = [{ ...rect, id: 7 }];
    const state = withMarks(left);
    expect(state).toMatchObject({ marks: left, past: [], next: 8 });
    expect(run([{ type: 'add', mark: text }], state).marks.at(-1)!.id).toBe(8);
  });

  it('hands the engine the marks in order, without ids or empty text', () => {
    const state = run([
      { type: 'add', mark: rect },
      { type: 'add', mark: { ...text, text: ' \n ' } },
      { type: 'add', mark: text },
    ]);
    expect(toMarks(state.marks)).toEqual([rect, text]);
    expect(toMarks(state.marks)[0]).not.toHaveProperty('id');
    expect(state.marks[0]).toHaveProperty('id', 1);
  });
});

describe('a place on screen', () => {
  const box = { left: 20, top: 100 };

  it('is the same place on the page at any zoom', () => {
    expect(pagePoint(170, 400, box, 0.5, PAGE)).toEqual([300, 600]);
    expect(pagePoint(620, 1300, box, 2, PAGE)).toEqual([300, 600]);
    expect(pagePoint(20, 100, box, 1.5, PAGE)).toEqual([0, 0]);
  });

  it('is measured on a turned page as the page is shown', () => {
    const turned = { width: 800, height: 600 };
    expect(pagePoint(20 + 700, 100 + 500, box, 1, turned)).toEqual([700, 500]);
    // The same place is off the page that stands upright.
    expect(pagePoint(20 + 700, 100 + 500, box, 1, PAGE)).toEqual([600, 500]);
  });

  it('never leaves the page, and is kept to a hundredth of a point', () => {
    expect(pagePoint(0, 0, box, 1, PAGE)).toEqual([0, 0]);
    expect(pagePoint(5000, 5000, box, 1, PAGE)).toEqual([600, 800]);
    expect(pagePoint(21, 101, box, 3, PAGE)).toEqual([0.33, 0.33]);
  });
});

describe('where a mark is', () => {
  it('is all it covers', () => {
    expect(boundsOf(rect)).toEqual({ x: 100, y: 200, width: 80, height: 40 });
    // A line that runs back and up, with half its width around it.
    expect(boundsOf(line)).toEqual({ x: 39, y: 199, width: 62, height: 32 });
    expect(boundsOf(ink)).toEqual({ x: 98, y: 98, width: 44, height: 24 });
    expect(boundsOf(highlight)).toEqual({ x: 10, y: 20, width: 100, height: 12 });
    expect(boundsOf(image)).toEqual({ x: 10, y: 10, width: 200, height: 100 });
  });

  it('is as large as text was laid out, or about as large until then', () => {
    expect(boundsOf(text, { width: 31, height: 17 })).toEqual({
      x: 50,
      y: 60,
      width: 31,
      height: 17,
    });
    const guessed = boundsOf({ ...text, text: 'abcd\nab' });
    expect(guessed.width).toBe(24);
    expect(guessed.height).toBeCloseTo(2 * 12 * 1.406);
  });

  it('moves every part of it', () => {
    expect(moved(text, 5, -10)).toMatchObject({ x: 55, y: 50, text: 'Hi' });
    expect(moved(line, 1, 2)).toMatchObject({ x: 101, y: 202, width: -60, height: 30 });
    expect(moved(image, -10, 0)).toMatchObject({ x: 0, y: 10, width: 200 });
    expect((moved(ink, 10, 20) as typeof ink & { points: Point[][] }).points).toEqual([
      [
        [110, 120],
        [150, 140],
      ],
      [[130, 130]],
    ]);
    expect(moved(highlight, 3, 4)).toMatchObject({
      rects: [{ x: 13, y: 24, width: 100, height: 12 }],
    });
    // The mark given is left as it was.
    expect(ink).toMatchObject({
      points: [
        [
          [100, 100],
          [140, 120],
        ],
        [[120, 110]],
      ],
    });
  });

  it('is not moved off its page', () => {
    const box = boundsOf(rect);
    expect(within(box, 30, 40, PAGE)).toEqual([30, 40]);
    expect(within(box, -500, -500, PAGE)).toEqual([-100, -200]);
    expect(within(box, 5000, 5000, PAGE)).toEqual([420, 560]);
    // What is larger than the page stays at its corner.
    expect(within({ x: 0, y: 0, width: 900, height: 900 }, 50, -50, PAGE)).toEqual([0, 0]);
  });
});

describe('sizing a mark', () => {
  it('takes hold of a box by its corners, a line by its ends, text and a dot not at all', () => {
    expect(handlesOf(rect)).toEqual([
      { handle: 'nw', x: 100, y: 200 },
      { handle: 'ne', x: 180, y: 200 },
      { handle: 'se', x: 180, y: 240 },
      { handle: 'sw', x: 100, y: 240 },
    ]);
    expect(handlesOf(line)).toEqual([
      { handle: 'start', x: 100, y: 200 },
      { handle: 'end', x: 40, y: 230 },
    ]);
    expect(handlesOf(text)).toEqual([]);
    expect(handlesOf(inkOf(0, [[5, 5]], { color: '#111111', width: 2 }))).toEqual([]);
    // Writing is held by the path itself, not by the pen's width around it.
    expect(handlesOf(ink)[0]).toEqual({ handle: 'nw', x: 100, y: 100 });
    expect(handlesOf(ink)[2]).toEqual({ handle: 'se', x: 140, y: 120 });
  });

  it('keeps the corner across where it is', () => {
    expect(resized(rect, 'se', [300, 300], PAGE)).toMatchObject({
      x: 100,
      y: 200,
      width: 200,
      height: 100,
    });
    expect(resized(rect, 'nw', [50, 150], PAGE)).toMatchObject({
      x: 50,
      y: 150,
      width: 130,
      height: 90,
    });
    expect(resized(rect, 'ne', [200, 190], PAGE)).toMatchObject({
      x: 100,
      y: 190,
      width: 100,
      height: 50,
    });
    expect(resized(rect, 'sw', [90, 260], PAGE)).toMatchObject({
      x: 90,
      y: 200,
      width: 90,
      height: 60,
    });
  });

  it('never turns a box inside out, nor makes it too small to hold', () => {
    expect(resized(rect, 'se', [0, 0], PAGE)).toMatchObject({
      x: 100,
      y: 200,
      width: 6,
      height: 6,
    });
    expect(resized(rect, 'nw', [500, 500], PAGE)).toMatchObject({
      x: 174,
      y: 234,
      width: 6,
      height: 6,
    });
  });

  it('stops at the edge of the page', () => {
    expect(resized(rect, 'se', [9999, 9999], PAGE)).toMatchObject({ width: 500, height: 600 });
    expect(resized(line, 'end', [-50, 9999], PAGE)).toMatchObject({ width: -100, height: 600 });
  });

  it('keeps the shape of a picture', () => {
    // Half as wide again wanted, and more than twice as high: the larger of the two, for both.
    expect(resized(image, 'se', [310, 260], PAGE)).toMatchObject({
      x: 10,
      y: 10,
      width: 500,
      height: 250,
    });
    // Towards the page's corner, as far as the nearer edge lets it.
    expect(resized(image, 'nw', [110, 0], PAGE)).toMatchObject({
      x: 0,
      y: 5,
      width: 210,
      height: 105,
    });
    expect(resized(image, 'nw', [160, 100], PAGE)).toMatchObject({
      x: 160,
      y: 85,
      width: 50,
      height: 25,
    });
    // No further than the page reaches.
    expect(resized(image, 'se', [5000, 5000], PAGE)).toMatchObject({ width: 590, height: 295 });
    // Its shorter side is still wide enough to take hold of.
    expect(resized(image, 'se', [0, 0], PAGE)).toMatchObject({ width: 12, height: 6 });
  });

  it('scales writing with its pen', () => {
    const twice = resized(ink, 'se', [180, 140], PAGE) as typeof ink & { points: Point[][] };
    expect(twice.points).toEqual([
      [
        [100, 100],
        [180, 140],
      ],
      [[140, 120]],
    ]);
    expect(twice.width).toBe(8);
    const half = resized(ink, 'nw', [120, 110], PAGE) as typeof twice;
    expect(half.points[0]).toEqual([
      [120, 110],
      [140, 120],
    ]);
    expect(half.width).toBe(2);
  });

  it('scales a flat stroke along its length', () => {
    const flat = inkOf(
      0,
      [
        [10, 50],
        [110, 50],
      ],
      { color: '#111111', width: 2 },
    );
    expect(resized(flat, 'se', [210, 90], PAGE)).toMatchObject({
      points: [
        [
          [10, 50],
          [210, 50],
        ],
      ],
      width: 4,
    });
  });

  it('moves one end of a line and leaves the other', () => {
    expect(resized(line, 'end', [200, 100], PAGE)).toMatchObject({
      x: 100,
      y: 200,
      width: 100,
      height: -100,
    });
    expect(resized(line, 'start', [10, 20], PAGE)).toMatchObject({
      x: 10,
      y: 20,
      width: 30,
      height: 210,
    });
  });

  it('stretches a highlight either way, and leaves text alone', () => {
    expect(resized(highlight, 'se', [60, 44], PAGE)).toMatchObject({
      rects: [{ x: 10, y: 20, width: 50, height: 24 }],
    });
    expect(resized(text, 'se', [300, 300], PAGE)).toBe(text);
  });
});

describe('making a mark', () => {
  const style = { color: '#1a56db', width: 4 };

  it('adds to a line only where the pen has gone somewhere', () => {
    const points: Point[] = [[10, 10]];
    expect(reach(points, [10.5, 10.5])).toBe(points);
    expect(reach(points, [11, 10])).toEqual([
      [10, 10],
      [11, 10],
    ]);
    expect(reach([], [3, 4])).toEqual([[3, 4]]);
    expect(reach(points, [10.9, 10], 1)).toBe(points);
  });

  it('takes a drag of a few points for a slip', () => {
    expect(tiny([10, 10], [12, 12])).toBe(true);
    expect(tiny([10, 10], [13, 13])).toBe(false);
  });

  it('draws, highlights and shapes with what was chosen', () => {
    expect(
      inkOf(
        2,
        [
          [1, 2],
          [3, 4],
        ],
        style,
      ),
    ).toEqual({
      type: 'ink',
      page: 2,
      points: [
        [
          [1, 2],
          [3, 4],
        ],
      ],
      width: 4,
      color: '#1a56db',
    });
    expect(highlightOf(1, [90, 40], [10, 20], '#ffe866')).toEqual({
      type: 'highlight',
      page: 1,
      rects: [{ x: 10, y: 20, width: 80, height: 20 }],
      color: '#ffe866',
    });
    // A box has no direction; a line runs from where it was begun.
    expect(shapeOf(0, 'ellipse', [90, 40], [10, 20], style)).toEqual({
      type: 'shape',
      page: 0,
      shape: 'ellipse',
      x: 10,
      y: 20,
      width: 80,
      height: 20,
      stroke: '#1a56db',
      strokeWidth: 4,
    });
    expect(shapeOf(0, 'arrow', [90, 40], [10, 20], style)).toMatchObject({
      shape: 'arrow',
      x: 90,
      y: 40,
      width: -80,
      height: -20,
    });
  });

  it('puts a picture down in the middle of what is seen, whole and on the page', () => {
    expect(placeBox({ width: 400, height: 200 }, PAGE, [300, 400])).toEqual({
      x: 180,
      y: 340,
      width: 240,
      height: 120,
    });
    // A tall one is held to its share of the height.
    expect(placeBox({ width: 100, height: 400 }, PAGE, [300, 400])).toMatchObject({
      width: 80,
      height: 320,
    });
    expect(placeBox({ width: 400, height: 200 }, PAGE, [0, 790])).toMatchObject({ x: 0, y: 680 });
    expect(placeBox({ width: 400, height: 200 }, PAGE, [590, 0], 0.5)).toMatchObject({
      x: 300,
      y: 0,
      width: 300,
    });
  });
});

describe('a signature', () => {
  const strokes: Point[][] = [
    [
      [40, 30],
      [140, 80],
    ],
    [],
    [[90, 55]],
  ];

  it('is kept as the writing alone', () => {
    expect(trimmed(strokes, 2.5)).toEqual({
      strokes: [
        [
          [0, 0],
          [100, 50],
        ],
        [[50, 25]],
      ],
      width: 100,
      height: 50,
      pen: 2.5,
    });
    expect(trimmed([[]], 2.5)).toBeUndefined();
    expect(trimmed([], 2.5)).toBeUndefined();
    // A dot still has a size to be placed by.
    expect(trimmed([[[7, 7]]], 2)).toMatchObject({ width: 1, height: 1 });
  });

  it('is told from anything else that was stored', () => {
    expect(isSignature(trimmed(strokes, 2.5))).toBe(true);
    for (const other of [null, undefined, 'x', {}, { strokes: [], width: 1, height: 1, pen: 1 }]) {
      expect(isSignature(other)).toBe(false);
    }
    expect(isSignature({ strokes: [[[1]]], width: 1, height: 1, pen: 1 })).toBe(false);
    expect(isSignature({ strokes: [[[1, 2]]], width: 0, height: 1, pen: 1 })).toBe(false);
  });

  it('is stamped as ink of the size of its box', () => {
    const sign = trimmed(strokes, 2.5)!;
    expect(stampOf(sign, 3, { x: 200, y: 300, width: 50, height: 25 }, '#111111')).toEqual({
      type: 'ink',
      page: 3,
      points: [
        [
          [200, 300],
          [250, 325],
        ],
        [[225, 312.5]],
      ],
      width: 1.25,
      color: '#111111',
    });
    // The pen is never too fine to see.
    expect(stampOf(sign, 0, { x: 0, y: 0, width: 10, height: 5 }, '#111111')).toMatchObject({
      width: 0.5,
    });
  });
});

describe('how a mark looks', () => {
  it('has the colour of its ink, which a picture has not', () => {
    expect([text, rect, ink, highlight, image].map(colourOf)).toEqual([
      '#111111',
      '#d92d20',
      '#111111',
      '#ffe866',
      undefined,
    ]);
    expect(recoloured(rect, '#16803c')).toMatchObject({ stroke: '#16803c', strokeWidth: 2 });
    expect(recoloured(text, '#16803c')).toMatchObject({ color: '#16803c', text: 'Hi' });
    expect(recoloured(image, '#16803c')).toBe(image);
  });

  it('has a size or a width, where it has either', () => {
    expect([text, rect, ink, highlight, image].map(weightOf)).toEqual([
      12,
      2,
      4,
      undefined,
      undefined,
    ]);
    expect(weighted(text, 24)).toMatchObject({ size: 24 });
    expect(weighted(rect, 8)).toMatchObject({ strokeWidth: 8, stroke: '#d92d20' });
    expect(weighted(ink, 1)).toMatchObject({ width: 1 });
    expect(weighted(highlight, 9)).toBe(highlight);
  });

  it('steps through the sizes, from one that is not among them too', () => {
    expect(step(TEXT_SIZES, 12, 1)).toBe(14);
    expect(step(TEXT_SIZES, 12, -1)).toBe(10);
    expect(step(TEXT_SIZES, 10, -1)).toBe(10);
    expect(step(TEXT_SIZES, 48, 1)).toBe(48);
    expect(step(STROKE_WIDTHS, 1.25, 1)).toBe(2);
    expect(step(STROKE_WIDTHS, 1.25, -1)).toBe(1);
    expect(step(STROKE_WIDTHS, 0.5, -1)).toBe(0.5);
  });

  it('is called what it is', () => {
    expect([text, rect, line, ink, highlight, image].map(nameOf)).toEqual([
      'Text: Hi',
      'Rectangle',
      'Line',
      'Drawing',
      'Highlight',
      'Picture',
    ]);
    expect(nameOf({ ...text, text: 'x'.repeat(60) })).toHaveLength(46);
  });
});
