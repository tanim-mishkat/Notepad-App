import { useEffect, useRef, useState, type PointerEvent } from 'react';
import Button from '../../ui/Button';
import Sheet from '../../ui/Sheet';
import { toast } from '../../ui/toast';
import { reach, trimmed, type Point, type Signature } from './markup';
import { clearSignature, loadSignature, saveSignature } from './signature';

/** The pad's pen, in its pixels. */
const PEN = 2.5;

const pathOf = (strokes: Point[][]) =>
  strokes
    .filter((stroke) => stroke.length)
    .map((s) => `M${(s.length > 1 ? s : [s[0]!, s[0]!]).map((p) => p.join(' ')).join('L')}`)
    .join('');

interface Props {
  open: boolean;
  onClose: () => void;
  onPlace: (sign: Signature) => void;
}

/** A signature is drawn by hand, once: after that the one that is kept is offered. */
export default function SignSheet({ open, onClose, onPlace }: Props) {
  // Not read yet, none, or the one that is kept.
  const [kept, setKept] = useState<Signature | null>();
  const [strokes, setStrokes] = useState<Point[][]>([]);
  const pen = useRef<number>(undefined);

  useEffect(() => {
    if (!open) return;
    let live = true;
    loadSignature().then(
      (sign) => live && setKept(sign ?? null),
      () => live && setKept(null),
    );
    return () => {
      live = false;
    };
  }, [open]);

  const at = (event: PointerEvent<HTMLDivElement>): Point => {
    const box = event.currentTarget.getBoundingClientRect();
    return [
      Math.round((event.clientX - box.left) * 10) / 10,
      Math.round((event.clientY - box.top) * 10) / 10,
    ];
  };
  const onDown = (event: PointerEvent<HTMLDivElement>) => {
    if (kept !== null || pen.current !== undefined || event.button !== 0) return;
    pen.current = event.pointerId;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.preventDefault();
    const p = at(event);
    setStrokes((all) => [...all, [p]]);
  };
  const onMove = (event: PointerEvent<HTMLDivElement>) => {
    if (pen.current !== event.pointerId) return;
    const p = at(event);
    setStrokes((all) => {
      const last = all.at(-1)!;
      const next = reach(last, p, 1);
      return next === last ? all : [...all.slice(0, -1), next];
    });
  };
  const onUp = (event: PointerEvent<HTMLDivElement>) => {
    if (pen.current === event.pointerId) pen.current = undefined;
  };

  const written = trimmed(strokes, PEN);
  const sign = kept ?? written;

  async function clear() {
    setStrokes([]);
    if (!kept) return;
    // The pad is offered again whether or not the old one could be let go.
    await clearSignature().catch(() => {});
    setKept(null);
  }

  async function place() {
    if (!sign) return;
    if (!kept) {
      await saveSignature(sign).catch(() => toast('Signature not kept for next time'));
    }
    onClose();
    onPlace(sign);
  }

  return (
    <Sheet open={open} onClose={onClose} label="Signature">
      <div className="flex flex-col gap-3 p-2">
        <h2 className="sr-only">Signature</h2>
        <div
          className="pdf-sign"
          data-pad={kept === null || undefined}
          role="img"
          aria-label={
            kept ? 'Your signature' : written ? 'Signature, drawn' : 'Signature pad, empty'
          }
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
        >
          {kept ? (
            <svg
              viewBox={`${-kept.pen} ${-kept.pen} ${kept.width + 2 * kept.pen} ${kept.height + 2 * kept.pen}`}
              aria-hidden
            >
              <path d={pathOf(kept.strokes)} strokeWidth={kept.pen} />
            </svg>
          ) : (
            <>
              <svg aria-hidden>
                <path d={pathOf(strokes)} strokeWidth={PEN} />
              </svg>
              {kept === null && !strokes.length && <p aria-hidden>Sign here</p>}
            </>
          )}
        </div>
        <p className="px-1 text-sm text-text-2">
          {kept ? 'Kept on this device.' : 'Drawn once, then kept on this device.'}
        </p>
        <div className="flex gap-3">
          <Button
            variant="secondary"
            className="flex-1"
            disabled={!kept && !strokes.length}
            onClick={clear}
          >
            Clear
          </Button>
          <Button className="flex-1" disabled={!sign} onClick={place}>
            Place
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
