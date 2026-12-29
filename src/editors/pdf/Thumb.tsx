import { memo, useEffect, useRef, useState } from 'react';
import type { PdfDocument, Rotation, Size } from './engine';

interface Props {
  /** Opens the file a page is in, when it is first asked for. */
  docOf: (source: number) => Promise<PdfDocument>;
  source: number;
  page: number;
  /** The page as its file shows it, in points. */
  size: Size;
  /** Turned further by this much. */
  rotate: Rotation;
  /** The room it has, in pixels. */
  width: number;
  height: number;
}

function release(canvas: Element | null | undefined) {
  if (canvas instanceof HTMLCanvasElement) canvas.width = canvas.height = 0;
}

/** The nearest way round from one angle to another. */
const turn = (from: number, to: number) => ((((to - from) % 360) + 540) % 360) - 180;

/** A page drawn small, turned as it will be saved. */
function Thumb({ docOf, source, page, size, rotate, width, height }: Props) {
  const holder = useRef<HTMLDivElement>(null);
  // Turns the short way: from 270 on to 0 is one more quarter, not three back.
  const [angle, setAngle] = useState<number>(rotate);
  if (turn(angle, rotate) !== 0) setAngle(angle + turn(angle, rotate));

  const sideways = rotate % 180 !== 0;
  const fit = Math.min(
    width / (sideways ? size.height : size.width),
    height / (sideways ? size.width : size.height),
  );
  const [w, h] = [
    Math.max(1, Math.round(size.width * fit)),
    Math.max(1, Math.round(size.height * fit)),
  ];
  const [boxW, boxH] = sideways ? [h, w] : [w, h];
  // Drawn for the larger of the two ways it can lie, so a turn needs no new drawing.
  const scale =
    (Math.min(width, height) / Math.min(size.width, size.height)) *
    Math.min(2, window.devicePixelRatio || 1);
  const drawn = Math.round(scale * 100) / 100;

  useEffect(() => {
    const controller = new AbortController();
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    let live = true;
    docOf(source)
      .then((opened) => opened.render(page, canvas, drawn, controller.signal))
      .then(
        () => {
          const into = holder.current;
          if (!live || !into) return release(canvas);
          const old = into.firstElementChild;
          into.replaceChildren(canvas);
          release(old);
        },
        // A page that cannot be drawn stays a blank sheet; saving says why if it matters.
        () => release(canvas),
      );
    return () => {
      live = false;
      controller.abort();
    };
  }, [docOf, source, page, drawn]);

  useEffect(() => {
    const into = holder.current;
    return () => release(into?.firstElementChild);
  }, []);

  return (
    // The box it takes up is the turned one, so a sideways page is still centred in its cell.
    <div className="relative" style={{ width: boxW, height: boxH }}>
      <div
        ref={holder}
        className="pdf-thumb"
        style={{
          position: 'absolute',
          left: (boxW - w) / 2,
          top: (boxH - h) / 2,
          width: w,
          height: h,
          rotate: `${angle}deg`,
        }}
      />
    </div>
  );
}

export default memo(Thumb);
