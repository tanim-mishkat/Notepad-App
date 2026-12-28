import { Link2, Link2Off } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import Button from '../../ui/Button';
import IconButton from '../../ui/IconButton';
import Segmented from '../../ui/Segmented';
import { lockedSize, scaledSize, type Size } from './edits';
import NumberField from './NumberField';

interface Props {
  /** The size without a resize: after crop and rotation. */
  base: Size;
  /** The size now. */
  size: Size;
  onApply: (size: Size) => void;
  onCancel: () => void;
}

const PERCENTS = [25, 50, 75, 100];

const sameShape = (a: Size, b: Size) =>
  lockedSize(b, 'width', a.width).height === a.height ||
  lockedSize(b, 'height', a.height).width === a.width;

export default function ResizeForm({ base, size, onApply, onCancel }: Props) {
  const [width, setWidth] = useState(String(size.width));
  const [height, setHeight] = useState(String(size.height));
  // A picture stretched earlier opens unlocked, so it is not snapped back.
  const [locked, setLocked] = useState(() => sameShape(size, base));

  const next = { width: Number(width), height: Number(height) };
  const valid = next.width >= 1 && next.height >= 1;
  const percent = PERCENTS.find((value) => {
    const scaled = scaledSize(base, value / 100);
    return scaled.width === next.width && scaled.height === next.height;
  });

  function type(side: keyof Size, digits: string) {
    const value = Number(digits);
    const other = locked && value >= 1 ? lockedSize(base, side, value) : undefined;
    if (side === 'width') {
      setWidth(digits);
      if (other) setHeight(String(other.height));
    } else {
      setHeight(digits);
      if (other) setWidth(String(other.width));
    }
  }

  function scale(value: number) {
    const scaled = scaledSize(base, value / 100);
    setWidth(String(scaled.width));
    setHeight(String(scaled.height));
    setLocked(true);
  }

  function lock() {
    setLocked(!locked);
    // Locking takes the width as given.
    if (!locked && next.width >= 1) setHeight(String(lockedSize(base, 'width', next.width).height));
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (valid) onApply(next);
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3 p-2">
      <h2 className="sr-only">Resize</h2>
      <div className="flex items-center gap-2">
        <NumberField
          label="Width"
          prefix="W"
          value={width}
          onChange={(digits) => type('width', digits)}
          className="flex-1"
        />
        <NumberField
          label="Height"
          prefix="H"
          value={height}
          onChange={(digits) => type('height', digits)}
          className="flex-1"
        />
        <IconButton
          icon={locked ? Link2 : Link2Off}
          label="Lock ratio"
          aria-pressed={locked}
          className="aria-pressed:bg-accent/15 aria-pressed:text-accent"
          onClick={lock}
        />
      </div>
      <Segmented
        label="Scale"
        value={percent ?? null}
        options={PERCENTS.map((value) => ({ value, label: `${value}%` }))}
        onChange={(value) => value !== null && scale(value)}
      />
      <div className="flex justify-end gap-2 pt-1">
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={!valid}>
          Done
        </Button>
      </div>
    </form>
  );
}
