import { memo, useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import Button from '../../ui/Button';
import ErrorText from '../../ui/ErrorText';
import type { PdfDocument, PdfLink, Size, TextItem } from './engine';
import { hitParts, indexPage, type Hit } from './find';
import { pageLinks, type LinkTarget } from './links';
import { naturalWidth } from './measure';
import { layerItems, partBox, spanBox } from './textLayer';

/** Text is laid out this many times its size and scaled down, clear of minimum font sizes. */
const TEXT_SCALE = 4;
/** A page flung past is gone before this is over, and is never drawn or read. */
const REST_MS = 70;
/** The most pixels one page is drawn with: beyond it, a zoomed page is softer, not missing. */
const MAX_PIXELS = 12_000_000;

/** What is laid over a page by whoever works on it. */
export interface LayerProps {
  page: number;
  /** As displayed, in points. */
  size: Size;
  /** Pixels to a point, as the page is on screen now. */
  view: number;
}

interface Props {
  doc: PdfDocument;
  page: number;
  /** As displayed, in points. */
  size: Size;
  /** Where it lies in the scroll, in pixels. */
  top: number;
  left: number;
  width: number;
  height: number;
  /** The width to draw for: the box's once a zoom has settled. */
  sharpWidth: number;
  hits?: Hit[];
  /** Which of the hits is the one being looked at. */
  current?: number;
  /** Changes when the match looked at is asked for again. */
  asked?: number;
  /** Says where a match of this page is, in its own pixels, for it to be brought into view. */
  onReveal: (page: number, hit: number, box: Box) => void;
  onLink: (target: LinkTarget) => void;
  /** Marks or fields, over the page and its text. */
  Layer?: ComponentType<LayerProps>;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

function release(canvas: Element | null | undefined) {
  // A canvas keeps its memory until it has no size.
  if (canvas instanceof HTMLCanvasElement) canvas.width = canvas.height = 0;
}

function PageView({
  doc,
  page,
  size,
  top,
  left,
  width,
  height,
  sharpWidth,
  hits,
  current,
  asked,
  onReveal,
  onLink,
  Layer,
}: Props) {
  const holder = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  const [items, setItems] = useState<TextItem[]>();
  const [links, setLinks] = useState<PdfLink[]>([]);

  const dpr = window.devicePixelRatio || 1;
  const wanted = (sharpWidth / size.width) * dpr;
  const scale = Math.min(wanted, Math.sqrt(MAX_PIXELS / (size.width * size.height)));

  useEffect(() => {
    const controller = new AbortController();
    // Drawn out of sight and swapped in whole, so the page never blanks.
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    let live = true;
    const timer = setTimeout(() => {
      doc.render(page, canvas, scale, controller.signal).then(
        () => {
          const into = holder.current;
          if (!live || !into) return release(canvas);
          const old = into.firstElementChild;
          into.replaceChildren(canvas);
          release(old);
          setFailed(false);
        },
        (error: Error) => {
          release(canvas);
          if (live && error.name !== 'AbortError') setFailed(true);
        },
      );
    }, REST_MS);
    return () => {
      live = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [doc, page, scale, tries]);

  useEffect(() => {
    const into = holder.current;
    return () => release(into?.firstElementChild);
  }, []);

  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      // A page without readable text or links is still a page.
      doc.text(page).then(
        (found) => live && setItems(found),
        () => {},
      );
      doc.links(page).then(
        (found) => live && setLinks(found),
        () => {},
      );
    }, REST_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [doc, page]);

  useEffect(() => {
    if (layer.current && items) layerItems.set(layer.current, items);
  }, [items]);

  const spans = useMemo(
    () => items?.map((item) => spanBox(item, TEXT_SCALE, naturalWidth(item.text))),
    [items],
  );
  const targets = useMemo(() => pageLinks(links, doc.info.pages.length), [links, doc]);

  const view = width / size.width;
  const marks = useMemo(() => {
    if (!items || !hits?.length) return [];
    const index = indexPage(items);
    return hits.map((hit) =>
      hitParts(index, hit).map((part) =>
        partBox(items[part.item]!, part.from, part.to, naturalWidth),
      ),
    );
  }, [items, hits]);

  // Said of the match looked at, and again when it is asked for again; not as the page is
  // zoomed. Whether that moves anything is for whoever asked.
  const first = current === undefined ? undefined : marks[current]?.[0];
  const reveal = useRef({ onReveal, view, current });
  useEffect(() => {
    reveal.current = { onReveal, view, current };
  });
  useEffect(() => {
    const { onReveal, view, current } = reveal.current;
    if (!first || current === undefined) return;
    onReveal(page, current, {
      x: first.x * view,
      y: first.y * view,
      width: first.width * view,
      height: first.height * view,
    });
  }, [first, page, asked]);

  return (
    <div
      className="pdf-page"
      role="group"
      aria-label={`Page ${page + 1}`}
      style={{ top, left, width, height }}
    >
      <div ref={holder} className="size-full" />
      {failed && (
        // Not paper: nothing of the page is here, and the words are the theme's own.
        <div className="pdf-layer flex flex-col items-center justify-center gap-2 bg-surface p-4">
          <ErrorText>This page could not be shown.</ErrorText>
          <Button variant="ghost" className="text-text" onClick={() => setTries(tries + 1)}>
            Retry
          </Button>
        </div>
      )}
      <div className="pdf-layer pointer-events-none" aria-hidden>
        {marks.map((parts, hit) =>
          parts.map((part, i) => (
            <div
              key={`${hit}-${i}`}
              className="pdf-hit"
              data-current={hit === current ? '' : undefined}
              style={{
                left: part.x * view,
                top: part.y * view,
                width: part.width * view,
                height: part.height * view,
                transform: part.angle ? `rotate(${part.angle}deg)` : undefined,
              }}
            />
          )),
        )}
      </div>
      <div
        ref={layer}
        className="pdf-layer pdf-text"
        data-page={page}
        style={{
          width: size.width * TEXT_SCALE,
          height: size.height * TEXT_SCALE,
          inset: 'auto',
          top: 0,
          left: 0,
          transformOrigin: '0 0',
          transform: `scale(${view / TEXT_SCALE})`,
        }}
      >
        {items?.map((item, i) => (
          <span key={i} data-i={i} dir={item.dir === 'rtl' ? 'rtl' : undefined} style={spans![i]}>
            {item.text}
          </span>
        ))}
        {targets.map(({ rect, target, label }, i) => (
          <button
            key={i}
            type="button"
            className="pdf-link"
            title={label}
            aria-label={`Link: ${label}`}
            style={{
              left: rect.x * TEXT_SCALE,
              top: rect.y * TEXT_SCALE,
              width: rect.width * TEXT_SCALE,
              height: rect.height * TEXT_SCALE,
            }}
            onClick={() => onLink(target)}
          />
        ))}
      </div>
      {Layer && <Layer page={page} size={size} view={view} />}
    </div>
  );
}

export default memo(PageView);
