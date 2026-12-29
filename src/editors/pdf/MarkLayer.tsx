import {
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from 'react';
import { PITCH } from '../../convert/lineLayout';
import type { Mark, Rect, Size } from './engine';
import {
  boundsOf,
  handlesOf,
  highlightOf,
  inkOf,
  moved,
  nameOf,
  pagePoint,
  reach,
  resized,
  shapeOf,
  tiny,
  within,
  type Handle,
  type Placed,
  type Point,
} from './markup';
import type { LayerProps } from './PageView';
import { MarkupContext, type MarkupContextValue, type TextDraft } from './useMarkup';

/**
 * Text is laid out this many times its size and scaled down: clear of minimum font sizes,
 * and of the zoom a phone makes when small letters are typed.
 */
const TEXT_SCALE = 4;
/** How much lower a browser sets a first line than the engine writes it, in sizes. */
const LIFT = 0.12;
const NUDGE: Record<string, Point> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

type Lettering = Pick<TextDraft, 'x' | 'y' | 'size' | 'color'>;

/** Where the engine will write it: from `x` to the page's edge, wrapped there. */
function lettering({ x, y, size, color }: Lettering, view: number, page: Size): CSSProperties {
  return {
    left: x * view,
    top: (y - LIFT * size) * view,
    maxWidth: Math.max(size * 2, page.width - x) * TEXT_SCALE,
    fontSize: size * TEXT_SCALE,
    lineHeight: PITCH,
    color,
    transform: `scale(${view / TEXT_SCALE})`,
    // One pixel of the screen, in the letters' own measure.
    ['--k' as string]: TEXT_SCALE / view,
  };
}

function Vector({ mark, box }: { mark: Extract<Mark, { type: 'ink' | 'shape' }>; box: Rect }) {
  const line = { fill: 'none', strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
  let drawn;
  if (mark.type === 'ink') {
    const d = mark.points
      .filter((stroke) => stroke.length)
      // A single point is a dot.
      .map((s) => `M${(s.length > 1 ? s : [s[0]!, s[0]!]).map((p) => p.join(' ')).join('L')}`)
      .join('');
    drawn = <path d={d} stroke={mark.color} strokeWidth={mark.width} {...line} />;
  } else {
    const { x, y, width, height, shape } = mark;
    const paint = { stroke: mark.stroke, strokeWidth: mark.strokeWidth, fill: mark.fill ?? 'none' };
    if (shape === 'rect') {
      drawn = <rect x={box.x} y={box.y} width={box.width} height={box.height} {...paint} />;
    } else if (shape === 'ellipse') {
      const [rx, ry] = [box.width / 2, box.height / 2];
      drawn = <ellipse cx={box.x + rx} cy={box.y + ry} rx={rx} ry={ry} {...paint} />;
    } else {
      const end: Point = [x + width, y + height];
      let d = `M${x} ${y}L${end.join(' ')}`;
      if (shape === 'arrow' && (width || height)) {
        // The head the engine draws: two barbs, a sixth of a turn off the line.
        const angle = Math.atan2(height, width);
        const length = Math.min(Math.hypot(width, height), Math.max(8, 4 * mark.strokeWidth));
        for (const side of [-1, 1]) {
          const turn = angle + Math.PI + (side * Math.PI) / 6;
          d += `M${end.join(' ')}L${end[0] + length * Math.cos(turn)} ${end[1] + length * Math.sin(turn)}`;
        }
      }
      drawn = <path d={d} {...paint} {...line} />;
    }
  }
  return (
    <svg
      viewBox={`${box.x} ${box.y} ${box.width || 1} ${box.height || 1}`}
      preserveAspectRatio="none"
      aria-hidden
    >
      {drawn}
    </svg>
  );
}

interface MarkProps {
  mark: Mark;
  /** None for a mark still being made. */
  id?: number;
  view: number;
  page: Size;
  selected?: boolean;
  reachable?: boolean;
  urlOf: (image: Blob) => string;
}

/** One mark as it will be on the page, and what it is taken hold of by. */
const MarkView = memo(function MarkView({
  mark,
  id,
  view,
  page,
  selected,
  reachable,
  urlOf,
}: MarkProps) {
  const role =
    id === undefined
      ? { 'aria-hidden': true }
      : {
          'data-mark': id,
          role: 'button',
          tabIndex: reachable ? 0 : -1,
          'aria-label': nameOf(mark),
          'aria-pressed': !!selected,
        };
  if (mark.type === 'text') {
    return (
      <div className="pdf-mark pdf-mark-text" {...role} style={lettering(mark, view, page)}>
        {mark.text}
      </div>
    );
  }
  const box = boundsOf(mark);
  const style: CSSProperties = {
    left: box.x * view,
    top: box.y * view,
    width: box.width * view,
    height: box.height * view,
    // A highlighter darkens what is under it, as it will in the file.
    ...(mark.type === 'highlight' && { background: mark.color, mixBlendMode: 'multiply' }),
  };
  return (
    <div className="pdf-mark" {...role} style={style}>
      {mark.type === 'image' && <img src={urlOf(mark.image)} alt="" draggable={false} />}
      {(mark.type === 'ink' || mark.type === 'shape') && <Vector mark={mark} box={box} />}
      {selected &&
        handlesOf(mark).map(({ handle, x, y }) => (
          <span
            key={handle}
            data-handle={handle}
            className="pdf-handle"
            style={{ left: (x - box.x) * view, top: (y - box.y) * view }}
          />
        ))}
    </div>
  );
});

interface EditorProps {
  draft: TextDraft;
  view: number;
  page: Size;
  onText: (text: string) => void;
  onDone: () => void;
}

/** Text typed where it will be, with the real keyboard. */
function TextEditor({ draft, view, page, onText, onDone }: EditorProps) {
  const field = useRef<HTMLTextAreaElement>(null);
  const style = lettering(draft, view, page);
  // As tall as what is typed.
  useLayoutEffect(() => {
    const element = field.current!;
    element.style.height = 'auto';
    element.style.height = `${element.scrollHeight}px`;
  }, [draft.text, draft.size]);
  return (
    <textarea
      ref={field}
      className="pdf-mark pdf-mark-text pdf-mark-edit"
      aria-label="Text"
      placeholder="Text"
      rows={1}
      autoFocus
      value={draft.text}
      style={{ ...style, width: style.maxWidth }}
      onChange={(event) => onText(event.target.value)}
      onBlur={onDone}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        onDone();
      }}
    />
  );
}

type Drag = { pointer: number } & (
  | { kind: 'draw'; points: Point[] }
  | { kind: 'box'; from: Point; to?: Point }
  | { kind: 'move'; mark: Placed; from: Point; box: Rect; was: boolean; made?: Mark }
  | { kind: 'size'; mark: Placed; handle: Handle; made?: Mark }
);

const markOf = (target: HTMLElement) => target.closest<HTMLElement>('[data-mark]');

/** Text is as large as the browser laid it out. */
function measured(element: HTMLElement | null): Size | undefined {
  if (!element?.classList.contains('pdf-mark-text') || !element.offsetWidth) return undefined;
  return {
    width: element.offsetWidth / TEXT_SCALE,
    height: element.offsetHeight / TEXT_SCALE,
  };
}

function Layer({ page, size, view, markup }: LayerProps & { markup: MarkupContextValue }) {
  const { state, act, live, tool, setTool, styles, editing, edit, commit, urlOf } = markup;
  const root = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  // A press that was taken as a drag is not also a click.
  const taken = useRef(false);
  const [preview, setPreview] = useState<{ id?: number; mark: Mark }>();
  const mine = state.marks.filter((mark) => mark.page === page);

  const at = (event: { clientX: number; clientY: number }) =>
    pagePoint(event.clientX, event.clientY, root.current!.getBoundingClientRect(), view, size);
  const find = (target: HTMLElement) => {
    const id = Number(markOf(target)?.dataset.mark);
    return mine.find((mark) => mark.id === id);
  };
  const drop = () => {
    drag.current = null;
    setPreview(undefined);
  };

  // A second finger is for the page: what the first was doing is let go.
  useEffect(() => {
    const onTouch = (event: TouchEvent) => {
      if (event.touches.length < 2 || !drag.current) return;
      drag.current = null;
      setPreview(undefined);
    };
    document.addEventListener('touchstart', onTouch, { passive: true });
    return () => document.removeEventListener('touchstart', onTouch);
  }, []);

  const boxed = (a: Point, b: Point) =>
    tool === 'highlight'
      ? highlightOf(page, a, b, styles.highlight)
      : shapeOf(page, styles.shape.kind, a, b, styles.shape);

  const startEdit = (mark: Placed) => {
    if (mark.type !== 'text') return;
    act({ type: 'select', id: mark.id });
    const { id, x, y, text, size, color } = mark;
    edit({ id, page, x, y, text, size, color });
  };

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    taken.current = false;
    const target = event.target as HTMLElement;
    if (!live || event.button !== 0 || target.closest('textarea')) return;
    if (drag.current) return drop();
    const pointer = event.pointerId;
    const take = () => {
      taken.current = true;
      event.currentTarget.setPointerCapture?.(pointer);
    };
    const p = at(event);
    if (tool === 'draw' || tool === 'highlight' || tool === 'shape') {
      take();
      event.preventDefault();
      if (tool !== 'draw') return void (drag.current = { kind: 'box', pointer, from: p });
      drag.current = { kind: 'draw', pointer, points: [p] };
      return setPreview({ mark: inkOf(page, [p], styles.draw) });
    }
    // Text is placed by a tap, which a finger that scrolls is not.
    if (tool) return;
    const mark = find(target);
    if (!mark) return;
    const was = state.selected === mark.id;
    const handle = target.closest<HTMLElement>('[data-handle]')?.dataset.handle as Handle;
    if (handle && was) {
      take();
      return void (drag.current = { kind: 'size', pointer, mark, handle });
    }
    // A finger on a mark that is not selected may be scrolling the page: its tap selects.
    if (!was && event.pointerType !== 'mouse') return;
    take();
    act({ type: 'select', id: mark.id });
    const box = boundsOf(mark, measured(markOf(target)));
    drag.current = { kind: 'move', pointer, mark, from: p, box, was };
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const now = drag.current;
    if (!now || now.pointer !== event.pointerId) return;
    const p = at(event);
    if (now.kind === 'draw') {
      const points = reach(now.points, p);
      if (points === now.points) return;
      now.points = points;
      setPreview({ mark: inkOf(page, points, styles.draw) });
    } else if (now.kind === 'box') {
      now.to = p;
      setPreview(tiny(now.from, p) ? undefined : { mark: boxed(now.from, p) });
    } else if (now.kind === 'move') {
      const [dx, dy] = within(now.box, p[0] - now.from[0], p[1] - now.from[1], size);
      // A press that hardly moves is a tap.
      if (!now.made && Math.hypot(dx, dy) * view < 3) return;
      now.made = moved(now.mark, dx, dy);
      setPreview({ id: now.mark.id, mark: now.made });
    } else {
      now.made = resized(now.mark, now.handle, p, size);
      setPreview({ id: now.mark.id, mark: now.made });
    }
  }

  function onPointerUp(event: PointerEvent<HTMLDivElement>) {
    const now = drag.current;
    if (!now || now.pointer !== event.pointerId) return;
    drop();
    if (now.kind === 'draw') {
      act({ type: 'add', mark: inkOf(page, now.points, styles.draw) }, 'Drawn');
    } else if (now.kind === 'box') {
      if (!now.to || tiny(now.from, now.to)) return;
      const mark = boxed(now.from, now.to);
      if (tool === 'highlight') return act({ type: 'add', mark }, 'Highlighted');
      // A shape is made one at a time, and is in hand to be put right.
      act({ type: 'add', mark, select: true }, 'Shape added');
      setTool(undefined);
    } else if (now.made) {
      act(
        { type: 'change', id: now.mark.id, mark: now.made },
        now.kind === 'move' ? 'Moved' : 'Resized',
      );
    } else if (now.kind === 'move' && now.was) startEdit(now.mark);
  }

  function onClick(event: MouseEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    if (!live || taken.current || target.closest('textarea')) return;
    const mark = find(target);
    if (tool === 'text') {
      if (mark?.type === 'text') return startEdit(mark);
      const { size: letters, color } = styles.text;
      const [x, y] = at(event);
      // The tap is where the first line's middle goes, with room left to write in.
      return edit({
        page,
        x: Math.max(0, Math.min(x, size.width - letters * 2)),
        y: Math.max(0, Math.min(y - (letters * PITCH) / 2, size.height - letters * PITCH)),
        text: '',
        size: letters,
        color,
      });
    }
    if (!tool) act({ type: 'select', id: mark?.id });
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    const mark = live && !target.closest('textarea') ? find(target) : undefined;
    if (!mark || markOf(target) !== target) return;
    const step = NUDGE[event.key];
    if (event.key === 'Enter' || event.key === ' ') {
      if (state.selected === mark.id) startEdit(mark);
      else act({ type: 'select', id: mark.id });
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      act({ type: 'remove', id: mark.id }, 'Deleted');
    } else if (step) {
      const by = event.shiftKey ? 10 : 1;
      const [dx, dy] = within(boundsOf(mark, measured(target)), step[0] * by, step[1] * by, size);
      act({ type: 'select', id: mark.id });
      act({ type: 'change', id: mark.id, mark: moved(mark, dx, dy) }, 'Moved');
    } else return;
    event.preventDefault();
  }

  return (
    <div
      ref={root}
      className="pdf-layer pdf-marks"
      data-live={live || undefined}
      data-tool={live ? tool : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={drop}
      onClick={onClick}
      onKeyDown={onKeyDown}
    >
      {mine.map((mark) => {
        if (editing?.id === mark.id) return null;
        const shown = preview?.id === mark.id ? preview.mark : mark;
        return (
          <MarkView
            key={mark.id}
            mark={shown}
            id={mark.id}
            view={view}
            page={size}
            selected={live && state.selected === mark.id}
            reachable={live && !tool}
            urlOf={urlOf}
          />
        );
      })}
      {preview && preview.id === undefined && (
        <MarkView mark={preview.mark} view={view} page={size} urlOf={urlOf} />
      )}
      {live && editing?.page === page && (
        <TextEditor
          draft={editing}
          view={view}
          page={size}
          onText={(text) => edit({ ...editing, text })}
          onDone={commit}
        />
      )}
    </div>
  );
}

/** The marks of one page, over it: drawn as they will be written, and worked on in place. */
export default function MarkLayer(props: LayerProps) {
  const markup = useContext(MarkupContext);
  return markup && <Layer {...props} markup={markup} />;
}
