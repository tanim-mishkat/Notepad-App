import { LoaderCircle } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from 'react';
import { openExternal } from '../../platform/open';
import type { Hit } from '../pdf/find';
import { anchorAt, clampZoom, offsetOf, zoomStep, type Anchor } from '../pdf/layout';
import { FRAME_HTML, hears, holdFrames, SANDBOX, SANDBOX_LISTENING, type DocLink } from './contain';
import { toDocError, type DocError } from './errors';
import { firstBelow, indexText, rangesOf, rectOf, type DocIndex } from './find';
import { fitScale, layoutSheets, PAD } from './fit';
import { attach, drawDoc, type Drawn, type Parsed } from './render';

// Before any frame is made.
holdFrames();

const LINE = 60;
/** Matches drawn at once: more than a screen ever shows. */
const MAX_MARKS = 400;
/** How far out of order a match may lie: columns and table cells do not read top to bottom. */
const SLACK = 48;

/** What was looked for, and which match is being looked at. */
export interface Found {
  index: DocIndex;
  hits: Hit[];
  at: number;
}

export interface DocViewHandle {
  zoomBy: (by: 1 | -1) => void;
  resetZoom: () => void;
  /** The document's text, once all of it is drawn. */
  index: () => Promise<DocIndex>;
  /** The first of `hits` at or below the top of what is seen; the first of all when none is. */
  firstSeen: (index: DocIndex, hits: Hit[]) => number;
}

interface Props {
  doc: Parsed;
  name: string;
  found: Found | null;
  onZoom: (zoom: number) => void;
  onFind: () => void;
  onEscape: () => void;
  /** There is nothing to show: the document is empty, or could not be drawn. */
  onEnd: (why: 'empty' | DocError) => void;
  ref: Ref<DocViewHandle>;
}

/** A place on screen held still while the sheets change size under it. */
interface Held {
  anchor: Anchor;
  /** How far across the sheets, 0 to 1. */
  across: number;
  x: number;
  y: number;
}

/** The sheets as they are before any scaling. */
interface Natural {
  width: number;
  heights: number[];
}

const NOTHING: Natural = { width: 0, heights: [] };
const same = (a: Natural, b: Natural) =>
  Math.abs(a.width - b.width) < 0.05 &&
  a.heights.length === b.heights.length &&
  a.heights.every((height, i) => Math.abs(height - b.heights[i]!) < 0.05);

const distance = (a: Touch, b: Touch) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

/**
 * A document as it would print, in a frame of its own that this app alone reaches into:
 * scaled to the width, scrolled by the app, and read like any other text.
 */
export default function DocView({ doc, name, found, onZoom, onFind, onEscape, onEnd, ref }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const [sandbox, setSandbox] = useState(SANDBOX);
  const [frame, setFrame] = useState<Document | null>(null);
  const [shown, setShown] = useState(false);
  const [natural, setNatural] = useState(NOTHING);
  const [view, setView] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState(1);
  // Resolved with the stage once every sheet is on it.
  const [whole] = useState(() => deferred<Element>());
  const indexed = useRef<Promise<DocIndex>>(undefined);
  const links = useRef<WeakMap<Element, DocLink>>(undefined);
  const marks = useRef<HTMLElement>(undefined);

  const scale = fitScale(view.width, natural.width, zoom);
  const layout = useMemo(
    () => layoutSheets(natural.heights, natural.width, scale),
    [natural, scale],
  );
  const { width } = layout;
  const inner = Math.max(view.width, width + 2 * PAD);
  const left = Math.round((inner - width) / 2);

  // What the handlers below work from: the layout as it is on screen now.
  const now = useRef({ layout, left, width, view, zoom, scale, found, onZoom, onFind, onEscape });
  useEffect(() => {
    now.current = { layout, left, width, view, zoom, scale, found, onZoom, onFind, onEscape };
  });
  const ended = useRef(onEnd);
  useEffect(() => {
    ended.current = onEnd;
  });
  const held = useRef<Held | null>(null);
  // The scale the frame was last given, which is the one its measurements are in.
  const applied = useRef(1);

  /** Remembers what is at `x`, `y` of the view, to be put back there after a change of size. */
  const hold = useCallback((x: number, y: number) => {
    const element = scroller.current;
    const { layout, left, width } = now.current;
    if (!element || !layout.tops.length || !width) return;
    held.current = {
      anchor: anchorAt(layout, element.scrollTop + y),
      across: (element.scrollLeft + x - left) / width,
      x,
      y,
    };
  }, []);

  /** Draws the matches near what is seen. They lie on the stage, so a zoom carries them. */
  const mark = useCallback(() => {
    const element = scroller.current;
    const layer = marks.current;
    if (!element || !layer) return;
    const { found, view, scale } = now.current;
    if (!found?.hits.length) return void layer.replaceChildren();
    const { index, hits, at } = found;
    const top = element.scrollTop - view.height;
    const bottom = element.scrollTop + 2 * view.height;
    const made: HTMLElement[] = [];
    let past = 0;
    const first = Math.max(0, firstBelow(index, hits, top) - SLACK);
    for (let i = first; i < hits.length && past < SLACK; i++) {
      past++;
      for (const range of rangesOf(index, hits[i]!)) {
        for (const rect of range.getClientRects?.() ?? []) {
          if (rect.top > bottom || rect.bottom < top || made.length >= MAX_MARKS) continue;
          past = 0;
          const box = layer.ownerDocument.createElement('i');
          box.style.left = `${rect.left / scale}px`;
          box.style.top = `${rect.top / scale}px`;
          box.style.width = `${rect.width / scale}px`;
          box.style.height = `${rect.height / scale}px`;
          if (i === at) box.dataset.current = '';
          made.push(box);
        }
      }
    }
    layer.replaceChildren(...made);
  }, []);

  // The frame is told its scale before it is next painted, and the scroll is put back.
  useLayoutEffect(() => {
    if (!frame) return;
    frame.documentElement.style.setProperty('--scale', `${scale}`);
    applied.current = scale;
  }, [frame, scale]);
  useLayoutEffect(() => {
    const element = scroller.current;
    const wanted = held.current;
    if (!element || !wanted || !layout.tops.length) return;
    held.current = null;
    element.scrollTop = offsetOf(layout, wanted.anchor) - wanted.y;
    element.scrollLeft = left + wanted.across * width - wanted.x;
  }, [layout, left, width]);

  // The frame wears the theme of the app around it.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!frame || !element) return;
    const root = frame.documentElement;
    const paint = () => {
      const style = getComputedStyle(element);
      root.style.setProperty('--desk', style.backgroundColor);
      for (const token of ['--paper', '--line', '--accent']) {
        root.style.setProperty(token, style.getPropertyValue(token));
      }
    };
    paint();
    const observer = new MutationObserver(paint);
    observer.observe(document.documentElement, { attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, [frame]);

  // The document is drawn into the frame once there is one.
  useEffect(() => {
    const stage = frame?.querySelector('.stage');
    if (!frame || !stage) return;
    const controller = new AbortController();
    const { signal } = controller;
    let drawn: Drawn | undefined;
    let watcher: IntersectionObserver | undefined;
    const draw = async () => {
      drawn = await drawDoc(doc, frame);
      if (signal.aborted) return drawn.close();
      if (drawn.empty) return ended.current('empty');
      const { show } = drawn;
      frame.head.append(...drawn.styles);
      links.current = drawn.links;
      marks.current = stage.appendChild(frame.createElement('div'));
      marks.current.className = 'marks';
      // A picture is read out of the file as it comes near.
      if (window.IntersectionObserver) {
        watcher = new IntersectionObserver(
          (entries) => {
            for (const { isIntersecting, target } of entries) {
              if (!isIntersecting) continue;
              watcher!.unobserve(target);
              void show(target);
            }
          },
          { rootMargin: '100% 0px' },
        );
        for (const picture of drawn.pictures) watcher.observe(picture);
      } else for (const picture of drawn.pictures) void show(picture);
      if (await attach(stage, drawn.sheets, signal, () => setShown(true))) whole.resolve(stage);
    };
    draw().catch((error) => signal.aborted || ended.current(toDocError(error)));
    return () => {
      controller.abort();
      watcher?.disconnect();
      drawn?.close();
      drawn?.styles.forEach((style) => style.remove());
      stage.replaceChildren();
    };
  }, [frame, doc, whole]);

  // The sheets are measured as they come, in their own units.
  useLayoutEffect(() => {
    const stage = frame?.querySelector('.stage');
    if (!stage || !window.ResizeObserver) return;
    const observer = new ResizeObserver(() => {
      const rects = [...stage.querySelectorAll(':scope > section')].map((sheet) =>
        sheet.getBoundingClientRect(),
      );
      const next = {
        width: Math.max(0, ...rects.map((rect) => rect.width)) / applied.current,
        heights: rects.map((rect) => rect.height / applied.current),
      };
      setNatural((last) => (same(last, next) ? last : next));
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, [frame]);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || !window.ResizeObserver) return;
    const observer = new ResizeObserver(() => {
      const size = { width: element.clientWidth, height: element.clientHeight };
      if (!size.width || !size.height) return;
      setView((last) => {
        if (last.width === size.width && last.height === size.height) return last;
        if (last.width && !held.current) hold(0, 0);
        return size;
      });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [hold]);

  const zoomAt = useCallback(
    (next: number, x?: number, y?: number) => {
      const { zoom, view } = now.current;
      const wanted = clampZoom(next);
      if (wanted === zoom) return;
      hold(x ?? view.width / 2, y ?? view.height / 2);
      setZoom(wanted);
      now.current.zoom = wanted;
      now.current.onZoom(wanted);
    },
    [hold],
  );

  useImperativeHandle(
    ref,
    () => ({
      zoomBy: (by) => zoomAt(zoomStep(now.current.zoom, by)),
      resetZoom: () => zoomAt(1),
      index: () => (indexed.current ??= whole.promise.then((stage) => indexText(stage))),
      firstSeen: (index, hits) => {
        const at = firstBelow(index, hits, scroller.current?.scrollTop ?? 0);
        return at < hits.length ? at : 0;
      },
    }),
    [zoomAt, whole],
  );

  // Scrolling is followed once a frame.
  const pending = useRef(0);
  const onScroll = () => {
    if (pending.current) return;
    pending.current = requestAnimationFrame(() => {
      pending.current = 0;
      mark();
    });
  };
  useEffect(() => () => cancelAnimationFrame(pending.current), []);
  useEffect(mark, [mark, found, layout]);

  // The match being looked at is brought into view.
  useEffect(() => {
    const element = scroller.current;
    const hit = found?.hits[found.at];
    const rect = hit && rectOf(found.index, hit);
    if (!element || !rect) return;
    const { view, left } = now.current;
    const margin = Math.min(48, view.height / 4);
    const above = rect.top < element.scrollTop + margin;
    if (above || rect.bottom > element.scrollTop + view.height - margin) {
      element.scrollTop = rect.top - view.height / 3;
    }
    const before = left + rect.left < element.scrollLeft;
    if (before || left + rect.right > element.scrollLeft + view.width) {
      element.scrollLeft = left + rect.left - view.width / 3;
    }
  }, [found]);

  // Two fingers and Ctrl+wheel zoom the sheets, not the app around them; the keys of a
  // reader work wherever focus rests. The frame is a document of its own, so it is told too.
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    /** A place in either document, as a place in the view. */
    const point = (x: number, y: number, from: EventTarget | null) => {
      const rect = element.getBoundingClientRect();
      const inside = from === frame ? frame?.defaultView?.frameElement : null;
      const origin = inside?.getBoundingClientRect() ?? { left: 0, top: 0 };
      return [x + origin.left - rect.left, y + origin.top - rect.top] as const;
    };
    let pinch: { distance: number; zoom: number } | null = null;
    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 2) return void (pinch = null);
      pinch = { distance: distance(event.touches[0]!, event.touches[1]!), zoom: now.current.zoom };
    };
    const onTouchMove = (event: TouchEvent) => {
      if (!pinch || event.touches.length !== 2) return;
      event.preventDefault();
      const [a, b] = [event.touches[0]!, event.touches[1]!];
      const middle = [(a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2] as const;
      const [x, y] = point(middle[0], middle[1], event.currentTarget);
      zoomAt((pinch.zoom * distance(a, b)) / (pinch.distance || 1), x, y);
    };
    const onTouchEnd = (event: TouchEvent) => {
      if (event.touches.length < 2) pinch = null;
    };
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      // A wheel click is about 100; a trackpad pinch comes in small steps.
      const step = Math.max(-50, Math.min(50, event.deltaY));
      const [x, y] = point(event.clientX, event.clientY, event.currentTarget);
      zoomAt(now.current.zoom * Math.exp(-step / 200), x, y);
    };
    // Safari's own trackpad pinch.
    let gesture = 1;
    const onGestureStart = (event: Event) => {
      event.preventDefault();
      gesture = now.current.zoom;
    };
    const onGestureChange = (event: Event) => {
      event.preventDefault();
      const { scale, clientX, clientY } = event as Event & {
        scale: number;
        clientX: number;
        clientY: number;
      };
      const [x, y] = point(clientX, clientY, event.currentTarget);
      zoomAt(gesture * scale, x, y);
    };

    /** Goes where a link of the document leads. False when it is no link. */
    const follow = (target: EventTarget | null) => {
      const anchor = (target as Element | null)?.closest?.('a[role=link]');
      const link = anchor && links.current?.get(anchor);
      if (!link) return false;
      if (link.type === 'url') openExternal(link.href);
      else {
        const place = frame?.getElementById(link.name);
        if (place) element.scrollTop = place.getBoundingClientRect().top - PAD;
      }
      return true;
    };
    const onClick = (event: Event) => {
      // Text being selected is not a link being followed.
      if (frame?.getSelection()?.isCollapsed === false) return;
      if (follow(event.target)) event.preventDefault();
    };

    const onKey = (event: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return;
      const command = event.ctrlKey || event.metaKey;
      if (command && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        return now.current.onFind();
      }
      const target = event.target as HTMLElement;
      if (target.matches?.('input, textarea, select, [contenteditable]')) return;
      if (event.key === 'Escape') return now.current.onEscape();
      if (event.key === 'Enter' && follow(target)) return event.preventDefault();
      const zooms: Record<string, () => void> = {
        '+': () => zoomAt(zoomStep(now.current.zoom, 1)),
        '=': () => zoomAt(zoomStep(now.current.zoom, 1)),
        '-': () => zoomAt(zoomStep(now.current.zoom, -1)),
        '0': () => command && zoomAt(1),
      };
      if (zooms[event.key] && !event.altKey && (command || event.key !== '0')) {
        event.preventDefault();
        return zooms[event.key]!();
      }
      // A focused control keeps its own keys; the sheets take the rest.
      if (command || event.altKey || (target !== element && target.matches?.('button, a, [role]')))
        return;
      const page = element.clientHeight * 0.9;
      const moves: Record<string, [number, number]> = {
        ArrowDown: [0, LINE],
        ArrowUp: [0, -LINE],
        ArrowRight: [LINE, 0],
        ArrowLeft: [-LINE, 0],
        PageDown: [0, page],
        PageUp: [0, -page],
        ' ': [0, event.shiftKey ? -page : page],
        Home: [0, -element.scrollHeight],
        End: [0, element.scrollHeight],
      };
      const move = moves[event.key];
      if (!move) return;
      event.preventDefault();
      element.scrollBy(move[0], move[1]);
    };

    const active = { passive: false };
    const stop: (() => void)[] = [];
    const listen = <T extends Event>(
      target: EventTarget,
      type: string,
      listener: (event: T) => void,
      options?: AddEventListenerOptions,
    ) => {
      target.addEventListener(type, listener as EventListener, options);
      stop.push(() => target.removeEventListener(type, listener as EventListener));
    };
    for (const target of frame ? [element, frame] : [element]) {
      listen(target, 'touchstart', onTouchStart, { passive: true });
      listen(target, 'touchmove', onTouchMove, active);
      listen(target, 'touchend', onTouchEnd);
      listen(target, 'touchcancel', onTouchEnd);
      listen(target, 'wheel', onWheel, active);
      listen(target, 'gesturestart', onGestureStart, active);
      listen(target, 'gesturechange', onGestureChange, active);
    }
    listen(window, 'keydown', onKey);
    if (frame) {
      listen(frame, 'keydown', onKey);
      listen(frame, 'click', onClick);
    }
    return () => stop.forEach((remove) => remove());
  }, [frame, zoomAt]);

  return (
    <div
      ref={scroller}
      // Focusable, so the keys work without a pointer.
      tabIndex={0}
      role="region"
      aria-label={name}
      aria-busy={!shown}
      className="doc-scroll relative min-h-0 flex-1 overflow-auto"
      onScroll={onScroll}
    >
      <div className="doc-sheets" style={{ width: inner, height: layout.total }}>
        <iframe
          // A frame cannot be given new limits: it is made again with them.
          key={sandbox}
          title={name}
          sandbox={sandbox}
          srcDoc={FRAME_HTML}
          className="doc-frame"
          style={{ left, width, height: layout.total }}
          onLoad={(event) => {
            const inside = event.currentTarget.contentDocument;
            if (!inside) return onEnd(toDocError(undefined));
            if (sandbox === SANDBOX && !hears(inside)) return setSandbox(SANDBOX_LISTENING);
            setFrame(inside);
          }}
        />
      </div>
      {!shown && (
        <div
          role="status"
          aria-label="Loading"
          className="absolute inset-0 grid place-items-center"
        >
          <LoaderCircle
            size={22}
            className="animate-spin text-text-3 transition delay-300 starting:opacity-0"
            aria-hidden
          />
        </div>
      )}
    </div>
  );
}
