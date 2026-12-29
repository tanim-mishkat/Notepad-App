import { Check } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import Button from '../../ui/Button';
import { COLUMN } from '../../ui/column';
import type { PdfDocument, Size } from './engine';
import { dropIndex, gridWindow } from './layout';
import type { OrganiseAction, OrganiseState, Slot } from './organise';
import Thumb from './Thumb';

const PAD = 12;
/** The narrowest a tile gets: three across on a small phone. */
const MIN_TILE = 108;
const MAX_COLUMNS = 8;
/** Room under a thumbnail for its number. */
const LABEL = 28;
/** How long a finger rests on a page before it is picked up. */
const HOLD_MS = 300;
const EDGE = 56;

interface Props {
  state: OrganiseState;
  /** Makes a step and says `done` of it, if it changed anything. */
  act: (action: OrganiseAction, done?: string) => void;
  sizeOf: (slot: Slot) => Size;
  docOf: (source: number) => Promise<PdfDocument>;
  /** The file an added page comes from. */
  nameOf: (source: number) => string | undefined;
  /** While a file is being written. */
  busy: boolean;
}

interface Press {
  key: number;
  /** The tile that was pressed: the one picked up, whatever the pointer is over by then. */
  tile: HTMLElement;
  pointer: number;
  touch: boolean;
  x: number;
  y: number;
  started: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

interface Drag {
  keys: number[];
  x: number;
  y: number;
  /** Where in the order they would go, and the row the pointer is over. */
  to: number;
  row: number;
}

/** Every page as a thumbnail, to be selected, moved, turned and removed. */
export default function Organiser({ state, act, sizeOf, docOf, nameOf, busy }: Props) {
  const { pages, selected } = state;
  const scroller = useRef<HTMLDivElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ width: 0, height: 0 });
  const [top, setTop] = useState(0);
  const [focusKey, setFocusKey] = useState<number | undefined>(pages[0]?.key);
  const [drag, setDrag] = useState<Drag | null>(null);
  const press = useRef<Press | null>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const wantFocus = useRef(false);
  const justDragged = useRef(false);
  const ghost = useRef<HTMLCanvasElement | null>(null);

  const columns = Math.min(MAX_COLUMNS, Math.max(2, Math.floor((view.width - 2 * PAD) / MIN_TILE)));
  const cell = Math.max(1, (view.width - 2 * PAD) / columns);
  const row = Math.round(cell * 1.3) + LABEL;
  const rows = Math.ceil(pages.length / columns);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || !window.ResizeObserver) return;
    // The desk is as wide as the screen; the pages keep to the column on it.
    const observer = new ResizeObserver(() =>
      setView({
        width: column.current?.clientWidth ?? element.clientWidth,
        height: element.clientHeight,
      }),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const frame = useRef(0);
  const onScroll = () => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      if (scroller.current) setTop(scroller.current.scrollTop);
    });
  };
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const indexOf = (key: number | undefined) => pages.findIndex((slot) => slot.key === key);
  // Focus stays on a page that exists: the one that took a deleted page's place.
  const focusAt = indexOf(focusKey);
  const lastFocusAt = useRef(0);
  useEffect(() => {
    if (focusAt >= 0) return void (lastFocusAt.current = focusAt);
    const next = pages[Math.min(lastFocusAt.current, pages.length - 1)];
    if (next) setFocusKey(next.key);
  }, [focusAt, pages]);

  useEffect(() => {
    if (!wantFocus.current || focusKey === undefined) return;
    const tile = grid.current?.querySelector<HTMLElement>(`[data-key="${focusKey}"]`);
    if (!tile) return;
    wantFocus.current = false;
    tile.focus({ preventScroll: true });
    tile.scrollIntoView({ block: 'nearest' });
  });

  /** The pages a step from this tile is for: the selection it is part of, or itself. */
  const targets = (key: number) =>
    selected.has(key)
      ? pages.filter((slot) => selected.has(slot.key)).map((slot) => slot.key)
      : [key];

  const place = useCallback(
    (x: number, y: number): Pick<Drag, 'to' | 'row'> => {
      const rect = grid.current!.getBoundingClientRect();
      const [gx, gy] = [x - rect.left - PAD, y - rect.top - PAD];
      return {
        to: dropIndex(gx, gy, columns, cell, row, pages.length),
        row: Math.min(Math.max(0, rows - 1), Math.max(0, Math.floor(gy / row))),
      };
    },
    [columns, cell, row, rows, pages.length],
  );

  function begin() {
    const now = press.current;
    if (!now || now.started) return;
    now.started = true;
    try {
      now.tile.setPointerCapture(now.pointer);
    } catch {
      // The pointer is already gone: its release ends the drag.
    }
    ghost.current = now.tile.querySelector('canvas');
    setDrag({ keys: targets(now.key), x: now.x, y: now.y, ...place(now.x, now.y) });
  }

  function end(drop: boolean) {
    const now = press.current;
    clearTimeout(now?.timer);
    press.current = null;
    if (!now?.started) return;
    justDragged.current = true;
    setTimeout(() => (justDragged.current = false));
    if (drop && drag) act({ type: 'move', keys: drag.keys, to: drag.to }, 'Moved');
    setDrag(null);
  }

  // A press ends wherever its pointer is let go, not only over a tile: one that is never
  // ended would pick a page up at the next move, with nothing held.
  const ending = useRef(end);
  useEffect(() => {
    ending.current = end;
  });
  useEffect(() => {
    const up = (event: globalThis.PointerEvent) => {
      if (press.current?.pointer === event.pointerId) ending.current(event.type === 'pointerup');
    };
    const away = () => ending.current(false);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    window.addEventListener('blur', away);
    return () => {
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      window.removeEventListener('blur', away);
    };
  }, []);

  const onPointerDown = (event: PointerEvent<HTMLElement>, key: number) => {
    if (event.button !== 0 || busy || press.current) return;
    const touch = event.pointerType !== 'mouse';
    press.current = {
      key,
      tile: event.currentTarget,
      pointer: event.pointerId,
      touch,
      x: event.clientX,
      y: event.clientY,
      started: false,
      // A finger that rests picks the page up; one that moves first is scrolling.
      timer: touch ? setTimeout(begin, HOLD_MS) : undefined,
    };
    pointer.current = { x: event.clientX, y: event.clientY };
  };

  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    const now = press.current;
    if (!now || now.pointer !== event.pointerId) return;
    // Let go where no release was heard.
    if (!now.touch && event.buttons === 0) return end(false);
    pointer.current = { x: event.clientX, y: event.clientY };
    if (!now.started) {
      const moved = Math.hypot(event.clientX - now.x, event.clientY - now.y);
      if (now.touch) {
        if (moved > 10) end(false);
        return;
      }
      if (moved < 6) return;
      begin();
    }
    setDrag(
      (last) =>
        last && {
          ...last,
          x: event.clientX,
          y: event.clientY,
          ...place(event.clientX, event.clientY),
        },
    );
  };

  // A page that is held does not scroll the grid. Listening from the start: a browser that
  // sees no such listener when the finger lands scrolls without asking.
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const stay = (event: TouchEvent) => {
      if (press.current?.started) event.preventDefault();
    };
    element.addEventListener('touchmove', stay, { passive: false });
    return () => element.removeEventListener('touchmove', stay);
  }, []);

  // The grid follows a held page at its edges.
  const dragging = drag !== null;
  useEffect(() => {
    const element = scroller.current;
    if (!element || !dragging) return;
    let frame = requestAnimationFrame(function follow() {
      const rect = element.getBoundingClientRect();
      const { x, y } = pointer.current;
      const speed =
        y < rect.top + EDGE
          ? -Math.min(16, (rect.top + EDGE - y) / 4)
          : y > rect.bottom - EDGE
            ? Math.min(16, (y - rect.bottom + EDGE) / 4)
            : 0;
      if (speed) {
        element.scrollTop += speed;
        setDrag((last) => last && { ...last, ...place(x, y) });
      }
      frame = requestAnimationFrame(follow);
    });
    return () => cancelAnimationFrame(frame);
  }, [dragging, place]);

  function onKeyDown(event: KeyboardEvent, key: number) {
    if (busy) return;
    const at = indexOf(key);
    const command = event.ctrlKey || event.metaKey;
    const steps: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -columns,
      ArrowDown: columns,
      Home: -at,
      End: pages.length - 1 - at,
    };
    const step = steps[event.key];
    if (step !== undefined && !command) {
      event.preventDefault();
      if (event.altKey) {
        // Alt moves the pages themselves, one place at a time.
        if (!event.key.startsWith('Arrow')) return;
        wantFocus.current = true;
        return act({ type: 'nudge', keys: targets(key), by: step < 0 ? -1 : 1 }, 'Moved');
      }
      const next = pages[Math.min(pages.length - 1, Math.max(0, at + step))];
      if (next) {
        wantFocus.current = true;
        setFocusKey(next.key);
      }
      return;
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      wantFocus.current = true;
      return act({ type: 'delete', keys: targets(key) }, 'Deleted');
    }
    if (event.key.toLowerCase() === 'r' && !command && !event.altKey) {
      event.preventDefault();
      return act({ type: 'rotate', keys: targets(key) }, 'Rotated');
    }
    if (event.key.toLowerCase() === 'a' && command) {
      event.preventDefault();
      return act({ type: 'selectAll' });
    }
  }

  const [first, last] = gridWindow(pages.length, columns, row, top - PAD, view.height, row * 2);
  // Kept drawn though out of sight: what has focus, and what is being dragged.
  const kept = new Set([focusKey, press.current?.key, ...(drag?.keys ?? [])]);
  const shown = pages.flatMap((slot, i) =>
    (i >= first && i <= last) || kept.has(slot.key) ? [{ slot, i }] : [],
  );
  const moving = new Set(drag?.keys);

  // At a row's end the mark stays in the row the pointer is on.
  const mark = drag && {
    row: Math.min(drag.row, Math.floor(drag.to / columns)),
    column: drag.to - Math.min(drag.row, Math.floor(drag.to / columns)) * columns,
  };

  return (
    <div
      ref={scroller}
      className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain bg-(--desk)"
      onScroll={onScroll}
    >
      <div ref={column} className={`${COLUMN} ${pages.length ? '' : 'h-full'}`}>
        {pages.length ? (
          <div
            ref={grid}
            role="group"
            aria-label="Pages"
            className="relative"
            style={{ height: rows * row + 2 * PAD }}
          >
            {view.width > 0 &&
              shown.map(({ slot, i }) => {
                const on = selected.has(slot.key);
                const from = nameOf(slot.source);
                return (
                  <button
                    key={slot.key}
                    type="button"
                    data-key={slot.key}
                    aria-pressed={on}
                    aria-label={`Page ${i + 1} of ${pages.length}${from ? `, from ${from}` : ''}${slot.rotate ? `, turned ${slot.rotate}°` : ''}`}
                    tabIndex={slot.key === focusKey ? 0 : -1}
                    className={`pdf-tile ${moving.has(slot.key) ? 'opacity-40' : ''} ${drag ? '' : 'touch-pan-y'}`}
                    style={{
                      width: cell,
                      height: row,
                      translate: `${PAD + (i % columns) * cell}px ${PAD + Math.floor(i / columns) * row}px`,
                    }}
                    onFocus={() => setFocusKey(slot.key)}
                    onKeyDown={(event) => onKeyDown(event, slot.key)}
                    onPointerDown={(event) => onPointerDown(event, slot.key)}
                    onPointerMove={onPointerMove}
                    onPointerUp={() => end(true)}
                    onPointerCancel={() => end(false)}
                    onContextMenu={(event) => event.preventDefault()}
                    onClick={(event) => {
                      if (justDragged.current || busy) return;
                      act({ type: event.shiftKey ? 'range' : 'toggle', key: slot.key });
                    }}
                  >
                    <span className="grid flex-1 place-items-center self-stretch">
                      {/* The mark sits on the page's own corner, whichever way it lies. */}
                      <span className="relative">
                        <Thumb
                          docOf={docOf}
                          source={slot.source}
                          page={slot.page}
                          size={sizeOf(slot)}
                          rotate={slot.rotate}
                          width={cell - 20}
                          height={row - LABEL - 12}
                        />
                        {on && (
                          <span className="absolute -top-2 -left-2 grid size-6 place-items-center rounded-full bg-accent text-inverse-text">
                            <Check size={14} strokeWidth={3} aria-hidden />
                          </span>
                        )}
                      </span>
                    </span>
                    <span
                      className={`h-7 text-xs leading-7 tabular-nums ${on ? 'font-semibold text-accent' : 'text-text-2'}`}
                      aria-hidden
                    >
                      {i + 1}
                    </span>
                  </button>
                );
              })}
            {mark && (
              <div
                aria-hidden
                className="pointer-events-none absolute w-[3px] rounded-full bg-accent"
                style={{
                  left: PAD + mark.column * cell - 1.5,
                  top: PAD + mark.row * row + 4,
                  height: row - LABEL - 8,
                }}
              />
            )}
          </div>
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-4 p-4 text-center">
            <p className="text-sm text-text-2">No pages left.</p>
            <Button variant="secondary" onClick={() => act({ type: 'undo' }, 'Undone')}>
              Undo
            </Button>
          </div>
        )}
      </div>
      {drag && (
        <div
          aria-hidden
          className="pointer-events-none fixed z-30 -translate-x-1/2 -translate-y-1/2"
          style={{ left: drag.x, top: drag.y }}
        >
          <canvas
            className="w-16 rounded-xs shadow-[0_0_0_1px_var(--line),var(--float)]"
            ref={(canvas) => {
              const source = ghost.current;
              if (!canvas || !source?.width) return;
              canvas.width = 128;
              canvas.height = Math.round((128 * source.height) / source.width);
              canvas.getContext('2d')?.drawImage(source, 0, 0, canvas.width, canvas.height);
            }}
          />
          {drag.keys.length > 1 && (
            <span className="absolute -top-2 -right-2 grid h-6 min-w-6 place-items-center rounded-full bg-accent px-1.5 text-xs font-semibold text-inverse-text tabular-nums">
              {drag.keys.length}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
