// The marks made on a PDF's pages before they are written into it: what there is to choose,
// and what placing, moving, sizing and undoing mean. Pure. Places are in the engine's own
// measure: points of the page as it is displayed, from its top-left corner.
import { PITCH } from '../../convert/lineLayout';
import type { Mark, Rect, Size } from './engine';

export interface Ink {
  name: string;
  value: string;
}

/** Colours of ink. They are written into the file as they are: content, not the app's colours. */
export const PEN_INKS: Ink[] = [
  { name: 'Black', value: '#111111' },
  { name: 'Red', value: '#d92d20' },
  { name: 'Blue', value: '#1a56db' },
  { name: 'Green', value: '#16803c' },
];
export const HIGHLIGHT_INKS: Ink[] = [
  { name: 'Yellow', value: '#ffe866' },
  { name: 'Green', value: '#a8f0a0' },
  { name: 'Pink', value: '#ffb3d9' },
];
/** Sizes of text and widths of line, in points. */
export const TEXT_SIZES = [10, 12, 14, 18, 24, 36, 48];
export const STROKE_WIDTHS = [1, 2, 4, 8];

export type Point = [number, number];
export type Placed = Mark & { id: number };
export type ShapeKind = Extract<Mark, { type: 'shape' }>['shape'];
/** The tools that work on the page itself. A picture and a signature are placed for you. */
export type DrawTool = 'text' | 'draw' | 'highlight' | 'shape';

export const SHAPES: { value: ShapeKind; label: string }[] = [
  { value: 'rect', label: 'Rectangle' },
  { value: 'ellipse', label: 'Ellipse' },
  { value: 'line', label: 'Line' },
  { value: 'arrow', label: 'Arrow' },
];

/** What a mark is called, for whoever cannot see it. */
export function nameOf(mark: Mark): string {
  if (mark.type === 'text') return `Text: ${mark.text.slice(0, 40)}`;
  if (mark.type === 'shape') return SHAPES.find((shape) => shape.value === mark.shape)!.label;
  return { ink: 'Drawing', highlight: 'Highlight', image: 'Picture' }[mark.type];
}

// --- what was done, and undoing it ---

export interface MarkupState {
  marks: Placed[];
  past: Placed[][];
  future: Placed[][];
  selected?: number;
  next: number;
}

export type MarkupAction =
  | { type: 'add'; mark: Mark; select?: boolean }
  | { type: 'change'; id: number; mark: Mark }
  | { type: 'remove'; id: number }
  | { type: 'select'; id?: number }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'reset' };

export const noMarks: MarkupState = { marks: [], past: [], future: [], next: 1 };

/** Marks brought back as they were left. */
export const withMarks = (marks: Placed[]): MarkupState => ({
  ...noMarks,
  marks,
  next: 1 + Math.max(0, ...marks.map((mark) => mark.id)),
});

/** As many steps as are kept to go back over. */
const HISTORY = 100;

const done = (state: MarkupState, marks: Placed[], selected?: number): MarkupState => ({
  ...state,
  marks,
  past: [...state.past, state.marks].slice(-HISTORY),
  future: [],
  selected,
});

function same(a: Mark, b: Mark) {
  const [one, other] = [a, b] as unknown as Record<string, unknown>[];
  return Object.keys(other!).every((key) => key === 'id' || one![key] === other![key]);
}

const kept = (marks: Placed[], id?: number) =>
  marks.some((mark) => mark.id === id) ? id : undefined;

export function markupReducer(state: MarkupState, action: MarkupAction): MarkupState {
  switch (action.type) {
    case 'add': {
      const mark = { ...action.mark, id: state.next } as Placed;
      const next = done(state, [...state.marks, mark], action.select ? mark.id : undefined);
      return { ...next, next: state.next + 1 };
    }
    case 'change': {
      const old = state.marks.find((mark) => mark.id === action.id);
      // What changes nothing is not a step to undo.
      if (!old || (old.type === action.mark.type && same(old, action.mark))) return state;
      const changed = { ...action.mark, id: action.id } as Placed;
      return done(
        state,
        state.marks.map((mark) => (mark === old ? changed : mark)),
        state.selected,
      );
    }
    case 'remove': {
      if (!state.marks.some((mark) => mark.id === action.id)) return state;
      const marks = state.marks.filter((mark) => mark.id !== action.id);
      return done(state, marks, kept(marks, state.selected));
    }
    case 'select': {
      const id = kept(state.marks, action.id);
      return id === state.selected ? state : { ...state, selected: id };
    }
    case 'undo': {
      const marks = state.past.at(-1);
      if (!marks) return state;
      return {
        ...state,
        marks,
        past: state.past.slice(0, -1),
        future: [state.marks, ...state.future],
        selected: kept(marks, state.selected),
      };
    }
    case 'redo': {
      const [marks, ...future] = state.future;
      if (!marks) return state;
      return {
        ...state,
        marks,
        past: [...state.past, state.marks],
        future,
        selected: kept(marks, state.selected),
      };
    }
    case 'reset':
      return noMarks;
  }
}

/** What the engine is asked to write: the marks in the order they were made. */
export const toMarks = (marks: Placed[]): Mark[] =>
  marks
    // Text that was emptied is no mark.
    .filter((mark) => mark.type !== 'text' || mark.text.trim() !== '')
    .map((placed) => {
      const mark: Partial<Placed> = { ...placed };
      delete mark.id;
      return mark as Mark;
    });

// --- where things are ---

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const round = (value: number) => Math.round(value * 100) / 100;

/**
 * A place on screen as a place on its page. `box` is where the page is drawn and `scale`
 * its pixels to a point, whatever the zoom; a turned page is measured as it is shown.
 */
export function pagePoint(
  clientX: number,
  clientY: number,
  box: { left: number; top: number },
  scale: number,
  page: Size,
): Point {
  return [
    round(clamp((clientX - box.left) / scale, 0, page.width)),
    round(clamp((clientY - box.top) / scale, 0, page.height)),
  ];
}

const isLine = (mark: Mark): mark is Extract<Mark, { type: 'shape' }> =>
  mark.type === 'shape' && (mark.shape === 'line' || mark.shape === 'arrow');

function around(points: Point[]): Rect {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** The box a mark is sized by: for writing, the path itself without the pen's width. */
function frameOf(mark: Mark, measured?: Size): Rect {
  switch (mark.type) {
    case 'text': {
      const lines = mark.text.split('\n');
      // Until it is laid out: about half its size a letter.
      const width = Math.max(1, ...lines.map((line) => line.length)) * mark.size * 0.5;
      return {
        x: mark.x,
        y: mark.y,
        width: measured?.width ?? width,
        height: measured?.height ?? lines.length * mark.size * PITCH,
      };
    }
    case 'ink':
      return around(mark.points.flat());
    case 'highlight':
      return around(
        mark.rects.flatMap((r): Point[] => [
          [r.x, r.y],
          [r.x + r.width, r.y + r.height],
        ]),
      );
    default:
      return around([
        [mark.x, mark.y],
        [mark.x + mark.width, mark.y + mark.height],
      ]);
  }
}

/** All a mark covers of its page. Text is as large as it was `measured` on screen. */
export function boundsOf(mark: Mark, measured?: Size): Rect {
  const frame = frameOf(mark, measured);
  const pad = mark.type === 'ink' ? mark.width / 2 : isLine(mark) ? mark.strokeWidth / 2 : 0;
  return {
    x: frame.x - pad,
    y: frame.y - pad,
    width: frame.width + 2 * pad,
    height: frame.height + 2 * pad,
  };
}

export function moved<T extends Mark>(mark: T, dx: number, dy: number): T {
  if (mark.type === 'ink') {
    const points = mark.points.map((stroke) =>
      stroke.map(([x, y]): Point => [round(x + dx), round(y + dy)]),
    );
    return { ...mark, points };
  }
  if (mark.type === 'highlight') {
    const rects = mark.rects.map((r) => ({ ...r, x: round(r.x + dx), y: round(r.y + dy) }));
    return { ...mark, rects };
  }
  return { ...mark, x: round(mark.x + dx), y: round(mark.y + dy) };
}

/** As much of a move as leaves `box` on its page. */
export function within(box: Rect, dx: number, dy: number, page: Size): Point {
  // Plus nothing: a move of none is not one of minus none.
  return [
    clamp(dx, -box.x, Math.max(-box.x, page.width - box.x - box.width)) + 0,
    clamp(dy, -box.y, Math.max(-box.y, page.height - box.y - box.height)) + 0,
  ];
}

export type Handle = 'nw' | 'ne' | 'se' | 'sw' | 'start' | 'end';

/** The smallest a side is made by dragging. */
const MIN_SIDE = 6;

/** Where a mark is taken hold of to size it. Text is sized by its letters, a dot not at all. */
export function handlesOf(mark: Mark): { handle: Handle; x: number; y: number }[] {
  if (mark.type === 'text') return [];
  if (isLine(mark)) {
    return [
      { handle: 'start', x: mark.x, y: mark.y },
      { handle: 'end', x: mark.x + mark.width, y: mark.y + mark.height },
    ];
  }
  const { x, y, width, height } = frameOf(mark);
  if (!width && !height) return [];
  return [
    { handle: 'nw', x, y },
    { handle: 'ne', x: x + width, y },
    { handle: 'se', x: x + width, y: y + height },
    { handle: 'sw', x, y: y + height },
  ];
}

/** The mark as it is in `to`, having been in `from`. */
function fitted(mark: Mark, from: Rect, to: Rect): Mark {
  const [sx, sy] = [
    from.width ? to.width / from.width : 1,
    from.height ? to.height / from.height : 1,
  ];
  const place = ([x, y]: Point): Point => [
    round(to.x + (x - from.x) * sx),
    round(to.y + (y - from.y) * sy),
  ];
  if (mark.type === 'ink') {
    const scale = from.width ? sx : sy;
    return {
      ...mark,
      points: mark.points.map((s) => s.map(place)),
      width: round(mark.width * scale),
    };
  }
  if (mark.type === 'highlight') {
    const rects = mark.rects.map((r) => {
      const [x, y] = place([r.x, r.y]);
      return { x, y, width: round(r.width * sx), height: round(r.height * sy) };
    });
    return { ...mark, rects };
  }
  if (mark.type === 'text') return mark;
  return {
    ...mark,
    x: round(to.x),
    y: round(to.y),
    width: round(to.width),
    height: round(to.height),
  };
}

/**
 * The mark with `handle` dragged to `to`. The corner across stays where it is; a picture and
 * writing keep their shape; nothing leaves the page.
 */
export function resized(mark: Mark, handle: Handle, to: Point, page: Size): Mark {
  const [px, py] = [clamp(to[0], 0, page.width), clamp(to[1], 0, page.height)];
  if (mark.type === 'text') return mark;
  if (isLine(mark)) {
    const [ex, ey] = [mark.x + mark.width, mark.y + mark.height];
    return handle === 'start'
      ? { ...mark, x: round(px), y: round(py), width: round(ex - px), height: round(ey - py) }
      : { ...mark, width: round(px - mark.x), height: round(py - mark.y) };
  }
  const frame = frameOf(mark);
  const [west, north] = [handle === 'nw' || handle === 'sw', handle === 'nw' || handle === 'ne'];
  const ax = west ? frame.x + frame.width : frame.x;
  const ay = north ? frame.y + frame.height : frame.y;
  let width = Math.max(MIN_SIDE, west ? ax - px : px - ax);
  let height = Math.max(MIN_SIDE, north ? ay - py : py - ay);
  if (mark.type === 'image' || mark.type === 'ink') {
    const over = (wanted: number, has: number) => (has > 0 ? wanted / has : 0);
    const room = (space: number, has: number) => (has > 0 ? space / has : Infinity);
    const most = Math.min(
      room(west ? ax : page.width - ax, frame.width),
      room(north ? ay : page.height - ay, frame.height),
    );
    const least = MIN_SIDE / Math.max(frame.width, frame.height);
    const scale = Math.min(
      most,
      Math.max(least, over(width, frame.width), over(height, frame.height)),
    );
    [width, height] = [frame.width * scale, frame.height * scale];
  }
  const box = { x: west ? ax - width : ax, y: north ? ay - height : ay, width, height };
  return fitted(mark, frame, box);
}

// --- making them ---

export interface Style {
  color: string;
  width: number;
}

/** A point is added to a line being drawn only when the pen has gone somewhere. */
export function reach(points: Point[], to: Point, gap = 0.75): Point[] {
  const last = points.at(-1);
  return last && Math.hypot(to[0] - last[0], to[1] - last[1]) < gap ? points : [...points, to];
}

/** Dragged too little to have been meant. */
export const tiny = (a: Point, b: Point) => Math.hypot(b[0] - a[0], b[1] - a[1]) < 4;

export const inkOf = (page: number, points: Point[], { color, width }: Style): Mark => ({
  type: 'ink',
  page,
  points: [points],
  width,
  color,
});

export const highlightOf = (page: number, a: Point, b: Point, color: string): Mark => ({
  type: 'highlight',
  page,
  rects: [around([a, b])],
  color,
});

export function shapeOf(page: number, shape: ShapeKind, a: Point, b: Point, style: Style): Mark {
  const paint = { stroke: style.color, strokeWidth: style.width };
  // A line runs from where it was begun; a box has no direction.
  const box =
    shape === 'line' || shape === 'arrow'
      ? { x: a[0], y: a[1], width: round(b[0] - a[0]), height: round(b[1] - a[1]) }
      : around([a, b]);
  return { type: 'shape', page, shape, ...box, ...paint };
}

/** Where something of `natural` shape is put down: around `at`, a good part of the page. */
export function placeBox(natural: Size, page: Size, at: Point, share = 0.4): Rect {
  const scale = Math.min(
    (page.width * share) / natural.width,
    (page.height * share) / natural.height,
  );
  const [width, height] = [round(natural.width * scale), round(natural.height * scale)];
  return {
    x: round(clamp(at[0] - width / 2, 0, page.width - width)),
    y: round(clamp(at[1] - height / 2, 0, page.height - height)),
    width,
    height,
  };
}

/** A signature as it is kept: the writing alone, measured from its own corner. */
export interface Signature {
  strokes: Point[][];
  width: number;
  height: number;
  /** The pen's width, in the same measure. */
  pen: number;
}

/** What was written on the pad, without the pad around it. Nothing, of nothing written. */
export function trimmed(strokes: Point[][], pen: number): Signature | undefined {
  const written = strokes.filter((stroke) => stroke.length);
  if (!written.length) return undefined;
  const box = around(written.flat());
  const moved = written.map((stroke) =>
    stroke.map(([x, y]): Point => [round(x - box.x), round(y - box.y)]),
  );
  return { strokes: moved, width: Math.max(1, box.width), height: Math.max(1, box.height), pen };
}

export function isSignature(value: unknown): value is Signature {
  const { strokes, width, height, pen } = (value ?? {}) as Partial<Signature>;
  return (
    Array.isArray(strokes) &&
    strokes.length > 0 &&
    strokes.every((s) => Array.isArray(s) && s.every((p) => Array.isArray(p) && p.length === 2)) &&
    [width, height, pen].every((n) => typeof n === 'number' && n > 0)
  );
}

/** The signature as ink in `box`, which has its shape. */
export function stampOf(sign: Signature, page: number, box: Rect, color: string): Mark {
  const scale = box.width / sign.width;
  const points = sign.strokes.map((stroke) =>
    stroke.map(([x, y]): Point => [round(box.x + x * scale), round(box.y + y * scale)]),
  );
  return { type: 'ink', page, points, width: round(Math.max(0.5, sign.pen * scale)), color };
}

// --- how they look ---

export const colourOf = (mark: Mark): string | undefined =>
  mark.type === 'image' ? undefined : mark.type === 'shape' ? mark.stroke : mark.color;

export function recoloured(mark: Mark, value: string): Mark {
  if (mark.type === 'image') return mark;
  return mark.type === 'shape' ? { ...mark, stroke: value } : { ...mark, color: value };
}

export const inksFor = (mark: Mark) => (mark.type === 'highlight' ? HIGHLIGHT_INKS : PEN_INKS);

/** The size of text, or the width of a line; nothing where a mark has neither. */
export function weightOf(mark: Mark): number | undefined {
  if (mark.type === 'text') return mark.size;
  if (mark.type === 'ink') return mark.width;
  return mark.type === 'shape' ? mark.strokeWidth : undefined;
}

export function weighted(mark: Mark, value: number): Mark {
  if (mark.type === 'text') return { ...mark, size: value };
  if (mark.type === 'ink') return { ...mark, width: value };
  return mark.type === 'shape' ? { ...mark, strokeWidth: value } : mark;
}

export const stepsFor = (mark: Mark) => (mark.type === 'text' ? TEXT_SIZES : STROKE_WIDTHS);

/** The next of `steps` above or below `value`, which need not be one of them; itself at the end. */
export function step(steps: number[], value: number, by: 1 | -1): number {
  const next = by > 0 ? steps.find((one) => one > value) : steps.findLast((one) => one < value);
  return next ?? value;
}
