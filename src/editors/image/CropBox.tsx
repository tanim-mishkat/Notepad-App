import { useState, type KeyboardEvent, type PointerEvent } from 'react';
import { dragRect, type Handle, type Rect, type Size } from './edits';

interface Props {
  /** The crop, in pixels of the picture as it is seen. */
  rect: Rect;
  bounds: Size;
  /** CSS pixels per picture pixel. */
  scale: { x: number; y: number };
  /** Width over height, when the shape is fixed. */
  ratio?: number;
  onChange: (rect: Rect) => void;
}

/** Each handle with where it sits on the crop, as fractions of its width and height. */
const HANDLES: [handle: Handle, label: string, x: number, y: number][] = [
  ['nw', 'Top left corner', 0, 0],
  ['n', 'Top edge', 0.5, 0],
  ['ne', 'Top right corner', 1, 0],
  ['e', 'Right edge', 1, 0.5],
  ['se', 'Bottom right corner', 1, 1],
  ['s', 'Bottom edge', 0.5, 1],
  ['sw', 'Bottom left corner', 0, 1],
  ['w', 'Left edge', 0, 0.5],
];

const CURSORS: Record<string, string> = {
  n: 'ns-resize',
  s: 'ns-resize',
  e: 'ew-resize',
  w: 'ew-resize',
  nw: 'nwse-resize',
  se: 'nwse-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
};

const ARROWS: Record<string, [dx: number, dy: number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/** Smallest crop a finger can still hold, in CSS pixels. */
const MIN_HELD = 24;

export default function CropBox({ rect, bounds, scale, ratio, onChange }: Props) {
  // Where a drag began. State, so the handlers below are plain closures.
  const [drag, setDrag] = useState<{ x: number; y: number; rect: Rect; handle: Handle }>();
  const min = Math.max(
    1,
    Math.min(MIN_HELD / scale.x, MIN_HELD / scale.y, bounds.width, bounds.height),
  );
  // One hundredth of the picture per key press; a single pixel with Shift.
  const step = Math.max(1, Math.round(Math.max(bounds.width, bounds.height) / 100));

  const start = (handle: Handle) => (event: PointerEvent<HTMLElement>) => {
    if (event.button > 0) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDrag({ x: event.clientX, y: event.clientY, rect, handle });
  };
  const move = (event: PointerEvent) => {
    if (!drag) return;
    const dx = (event.clientX - drag.x) / scale.x;
    const dy = (event.clientY - drag.y) / scale.y;
    onChange(dragRect(drag.rect, drag.handle, dx, dy, bounds, ratio, min));
  };
  const end = () => setDrag(undefined);
  const nudge = (handle: Handle) => (event: KeyboardEvent) => {
    const arrow = ARROWS[event.key];
    if (!arrow) return;
    event.preventDefault();
    event.stopPropagation();
    const by = event.shiftKey ? 1 : step;
    onChange(dragRect(rect, handle, arrow[0] * by, arrow[1] * by, bounds, ratio, min));
  };

  const place = {
    left: rect.x * scale.x,
    top: rect.y * scale.y,
    width: rect.width * scale.x,
    height: rect.height * scale.y,
  };

  return (
    <>
      <div className="crop-shade">
        <div style={place} />
      </div>
      <div
        role="group"
        aria-label="Crop area"
        tabIndex={0}
        className="crop-area"
        style={place}
        onPointerDown={start('move')}
        // A handle's moves arrive here too.
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        onKeyDown={nudge('move')}
      >
        {HANDLES.map(([handle, label, x, y]) => (
          <button
            key={handle}
            type="button"
            aria-label={label}
            className="crop-handle"
            style={{ left: `${x * 100}%`, top: `${y * 100}%`, cursor: CURSORS[handle] }}
            onPointerDown={start(handle)}
            onKeyDown={nudge(handle)}
          />
        ))}
      </div>
    </>
  );
}
