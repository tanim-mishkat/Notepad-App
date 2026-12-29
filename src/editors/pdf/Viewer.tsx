import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type Ref,
} from 'react';
import { openExternal } from '../../platform/open';
import { toast } from '../../ui/toast';
import type { PdfDocument } from './engine';
import type { Found, Hit } from './find';
import {
  anchorAt,
  clampZoom,
  layoutPages,
  offsetOf,
  pageAt,
  windowOf,
  zoomStep,
  type Anchor,
} from './layout';
import type { LinkTarget } from './links';
import PageView, { type Box, type LayerProps } from './PageView';
import { selectedText } from './textLayer';

/** Space beside the pages. */
const PAD = 12;
/** A page fitted to the width is not made wider than is good to read. */
const MAX_FIT = 880;
/** How long a zoom rests before the pages are drawn again for it. */
const SETTLE_MS = 180;
const LINE = 60;

export interface ViewerHandle {
  goTo: (page: number) => void;
  zoomBy: (by: 1 | -1) => void;
  resetZoom: () => void;
  /** The page being read, for whoever starts something from it. */
  page: () => number;
  /** The middle of what is seen, as a place on its page, in points. */
  centre: () => { page: number; x: number; y: number } | undefined;
}

interface Props {
  doc: PdfDocument;
  name: string;
  /** In view: a viewer behind another mode holds no pages. */
  active: boolean;
  hits?: (Hit[] | undefined)[];
  current?: Found | null;
  /** Counts the times a match was asked for, so the same one is shown again. */
  asked?: number;
  onPage: (page: number) => void;
  onZoom: (zoom: number) => void;
  onFind: () => void;
  /** Laid over every page that is drawn. */
  layer?: ComponentType<LayerProps>;
  ref: Ref<ViewerHandle>;
}

/** A place on screen held still while the pages change size under it. */
interface Held {
  anchor: Anchor;
  /** How far across the page, 0 to 1. */
  across: number;
  x: number;
  y: number;
}

const distance = (a: Touch, b: Touch) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);

/** Every page under the other, drawn only near what is seen. */
export default function Viewer({
  doc,
  name,
  active,
  hits,
  current,
  asked = 0,
  onPage,
  onZoom,
  onFind,
  layer,
  ref,
}: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState(1);
  const [sharp, setSharp] = useState(1);
  const [top, setTop] = useState(0);
  const { pages } = doc.info;

  const fit = Math.max(1, Math.min(view.width - 2 * PAD, MAX_FIT));
  const width = Math.round(fit * zoom);
  const layout = useMemo(() => layoutPages(pages, width), [pages, width]);
  const inner = Math.max(view.width, width + 2 * PAD);
  const left = Math.round((inner - width) / 2);

  // What the handlers below work from: the layout as it is on screen now.
  const now = useRef({ layout, left, width, view, zoom, active, onPage, onZoom, onFind });
  useEffect(() => {
    now.current = { layout, left, width, view, zoom, active, onPage, onZoom, onFind };
  });
  const held = useRef<Held | null>(null);

  /** What is at `x`, `y` of the view, as a place in the document. */
  const capture = useCallback((x: number, y: number): Held | null => {
    const element = scroller.current;
    const { layout, left, width } = now.current;
    if (!element || !layout.tops.length) return null;
    return {
      anchor: anchorAt(layout, element.scrollTop + y),
      across: (element.scrollLeft + x - left) / width,
      x,
      y,
    };
  }, []);
  /** Remembers that place, to be put back there after a change of size. */
  const hold = useCallback(
    (x: number, y: number) => {
      held.current = capture(x, y) ?? held.current;
    },
    [capture],
  );
  // Where reading was when last seen: a hidden scroller forgets its own position.
  const place = useRef<Held | null>(null);
  useLayoutEffect(() => {
    if (active && place.current && !held.current) held.current = place.current;
  }, [active]);

  useLayoutEffect(() => {
    const element = scroller.current;
    const wanted = held.current;
    if (!element || !wanted || !active || !layout.tops.length) return;
    held.current = null;
    element.scrollTop = offsetOf(layout, wanted.anchor) - wanted.y;
    element.scrollLeft = left + wanted.across * width - wanted.x;
  }, [layout, left, width, active]);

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

  // Pages are drawn again once a zoom has come to rest; until then they are stretched.
  useEffect(() => {
    const timer = setTimeout(() => setSharp(zoom), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [zoom]);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || !window.ResizeObserver) return;
    const observer = new ResizeObserver(() => {
      const size = { width: element.clientWidth, height: element.clientHeight };
      // Hidden behind another mode: the place is kept for coming back.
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

  const goTo = useCallback((page: number) => {
    const element = scroller.current;
    const { layout } = now.current;
    if (!element || !layout.tops.length) return;
    const at = Math.min(layout.tops.length - 1, Math.max(0, page));
    element.scrollTop = layout.tops[at]! - PAD / 2;
  }, []);

  /** The page being read: the one a third of the way down, the last at the very end. */
  const pageNow = useCallback(() => {
    const element = scroller.current;
    const { layout, view } = now.current;
    if (!element || !layout.tops.length) return 0;
    if (element.scrollTop + view.height >= layout.total - 1) return layout.tops.length - 1;
    return pageAt(layout, element.scrollTop + view.height / 3);
  }, []);

  const centre = useCallback(() => {
    const element = scroller.current;
    const { layout, left, width, view } = now.current;
    if (!element || !layout.tops.length) return undefined;
    const y = element.scrollTop + view.height / 2;
    // Between two pages, the one whose middle is nearer.
    const page = pageAt(layout, y);
    const size = pages[page]!;
    const scale = width / size.width;
    const within = (value: number, most: number) => Math.max(0, Math.min(most, value));
    return {
      page,
      x: within((element.scrollLeft + view.width / 2 - left) / scale, size.width),
      y: within((y - layout.tops[page]!) / scale, size.height),
    };
  }, [pages]);

  useImperativeHandle(
    ref,
    () => ({
      goTo,
      zoomBy: (by) => zoomAt(zoomStep(now.current.zoom, by)),
      resetZoom: () => zoomAt(1),
      page: pageNow,
      centre,
    }),
    [goTo, zoomAt, pageNow, centre],
  );

  // Scrolling is followed once a frame.
  const frame = useRef(0);
  const onScroll = () => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const element = scroller.current;
      if (!element || !now.current.active) return;
      setTop(element.scrollTop);
      place.current = capture(0, 0);
      now.current.onPage(pageNow());
    });
  };
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  useEffect(() => {
    if (active && layout.tops.length) onPage(pageNow());
    // Told again when the layout changes under the same scroll position.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, active]);

  // Two fingers and Ctrl+wheel zoom the pages, not the app around them.
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const point = (x: number, y: number) => {
      const rect = element.getBoundingClientRect();
      return [x - rect.left, y - rect.top] as const;
    };
    let pinch: { distance: number; zoom: number; x: number; y: number } | null = null;
    const middle = (a: Touch, b: Touch) =>
      point((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 2) return void (pinch = null);
      const [a, b] = [event.touches[0]!, event.touches[1]!];
      const [x, y] = middle(a, b);
      pinch = { distance: distance(a, b), zoom: now.current.zoom, x, y };
    };
    const onTouchMove = (event: TouchEvent) => {
      if (!pinch || event.touches.length !== 2) return;
      event.preventDefault();
      const [a, b] = [event.touches[0]!, event.touches[1]!];
      const [x, y] = middle(a, b);
      // Two fingers carry the pages with them as well: under a pen, one finger cannot.
      element.scrollBy(pinch.x - x, pinch.y - y);
      [pinch.x, pinch.y] = [x, y];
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
      const [x, y] = point(event.clientX, event.clientY);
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
      const [x, y] = point(clientX, clientY);
      zoomAt(gesture * scale, x, y);
    };
    const active = { passive: false };
    element.addEventListener('touchstart', onTouchStart, { passive: true });
    element.addEventListener('touchmove', onTouchMove, active);
    element.addEventListener('touchend', onTouchEnd);
    element.addEventListener('touchcancel', onTouchEnd);
    element.addEventListener('wheel', onWheel, active);
    element.addEventListener('gesturestart', onGestureStart, active);
    element.addEventListener('gesturechange', onGestureChange, active);
    return () => {
      element.removeEventListener('touchstart', onTouchStart);
      element.removeEventListener('touchmove', onTouchMove);
      element.removeEventListener('touchend', onTouchEnd);
      element.removeEventListener('touchcancel', onTouchEnd);
      element.removeEventListener('wheel', onWheel);
      element.removeEventListener('gesturestart', onGestureStart);
      element.removeEventListener('gesturechange', onGestureChange);
    };
  }, [zoomAt]);

  // The keys of a reader, wherever focus rests outside a control.
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      const element = scroller.current;
      if (!element || document.querySelector('dialog[open]')) return;
      const command = event.ctrlKey || event.metaKey;
      if (command && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        return now.current.onFind();
      }
      const target = event.target as HTMLElement;
      if (target.matches?.('input, textarea, select, [contenteditable]')) return;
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
      if (command && event.key.toLowerCase() === 'a') {
        // All of the document's text, and none of the screen around it.
        event.preventDefault();
        return void document.getSelection()?.selectAllChildren(element);
      }
      // A focused control keeps its own keys; the pages take the rest.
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
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, zoomAt]);

  // A match is brought into view once each time it is asked for: when it becomes the one
  // looked at, or is asked for again. Results still coming in and pages drawn again as
  // they scroll past ask for nothing, so reading on is not pulled back.
  const [matchPage, matchHit] = [current?.page, current?.hit];
  const wanted = useRef<Found | null>(null);
  useLayoutEffect(() => {
    wanted.current =
      matchPage === undefined || matchHit === undefined ? null : { page: matchPage, hit: matchHit };
  }, [matchPage, matchHit, asked]);
  useEffect(() => {
    const element = scroller.current;
    const { layout, view } = now.current;
    if (!element || matchPage === undefined) return;
    const pageTop = layout.tops[matchPage];
    if (pageTop === undefined) return;
    const bottom = pageTop + layout.heights[matchPage]!;
    // Its page may not be drawn yet; once it is in reach, the page itself says where the match is.
    if (bottom < element.scrollTop || pageTop > element.scrollTop + view.height) goTo(matchPage);
  }, [matchPage, matchHit, asked, goTo]);

  const onReveal = useCallback((page: number, hit: number, box: Box) => {
    const element = scroller.current;
    const { layout, left, view } = now.current;
    const want = wanted.current;
    if (!element || layout.tops[page] === undefined) return;
    if (want?.page !== page || want.hit !== hit) return;
    wanted.current = null;
    const [x, y] = [left + box.x, layout.tops[page] + box.y];
    const margin = Math.min(48, view.height / 4, view.width / 4);
    if (y < element.scrollTop + margin || y + box.height > element.scrollTop + view.height - margin)
      element.scrollTop = y - view.height / 3;
    // Zoomed in, the page is wider than the view.
    if (x < element.scrollLeft + margin || x + box.width > element.scrollLeft + view.width - margin)
      element.scrollLeft = x - view.width / 3;
  }, []);

  const onLink = useCallback(
    (target: LinkTarget) =>
      target.type === 'page' ? goTo(target.page) : openExternal(target.href),
    [goTo],
  );

  const [first, last] = active
    ? windowOf(layout, top, view.height, Math.max(view.height, 400))
    : [0, -1];
  const sharpWidth = Math.round(fit * sharp);

  return (
    <div
      ref={scroller}
      // Focusable, so the keys work without a pointer.
      tabIndex={0}
      role="region"
      aria-label={`${name}, ${pages.length} ${pages.length === 1 ? 'page' : 'pages'}`}
      className="pdf-scroll relative min-h-0 flex-1 overflow-auto bg-(--desk)"
      onScroll={onScroll}
      onCopy={(event) => {
        // Runs lie over the page in no order a browser would copy them in.
        const selection = document.getSelection();
        const text = selectedText(event.currentTarget, selection);
        if (!text) return;
        event.clipboardData.setData('text/plain', text);
        event.preventDefault();
        // Select all takes the pages that are drawn, which a long file is not all of.
        const range = selection!.getRangeAt(0);
        const all = [range.startContainer, range.endContainer].every(
          (node) => node === event.currentTarget,
        );
        if (all && last - first + 1 < pages.length) toast('Copied visible pages');
      }}
    >
      <div className="relative" style={{ width: inner, height: layout.total }}>
        {view.width > 0 &&
          Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => {
            const page = first + i;
            return (
              <PageView
                key={page}
                doc={doc}
                page={page}
                size={pages[page]!}
                top={layout.tops[page]!}
                left={left}
                width={width}
                height={layout.heights[page]!}
                sharpWidth={sharpWidth}
                hits={hits?.[page]}
                current={current?.page === page ? current.hit : undefined}
                asked={current?.page === page ? asked : undefined}
                onReveal={onReveal}
                onLink={onLink}
                Layer={layer}
              />
            );
          })}
      </div>
    </div>
  );
}
