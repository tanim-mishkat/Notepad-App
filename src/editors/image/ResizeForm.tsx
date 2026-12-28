import { Link2, Link2Off } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import Button from '../../ui/Button';
import IconButton from '../../ui/IconButton';
import Segmented from '../../ui/Segmented';
import { scaledSize, type Scale, type Size } from './edits';
import NumberField from './NumberField';

interface Props {
  /** The size without a resize: after crop and rotation. */
  base: Size;
  /** The resize now; one on both sides without any. */
  scale: Scale;
  onApply: (scale: Scale) => void;
  onCancel: () => void;
}

const PERCENTS = [25, 50, 75, 100];

export default function ResizeForm({ base, scale, onApply, onCancel }: Props) {
  // The scale is what is kept; the fields show it in whole pixels.
  const [next, setNext] = useState(scale);
  const [typed, setTyped] = useState(() => {
    const size = scaledSize(base, scale);
    return { width: String(size.width), height: String(size.height) };
  });
  // Locked is one scale for both sides, so a stretched picture opens unlocked.
  const [locked, setLocked] = useState(scale.x === scale.y);

  const valid = Number(typed.width) >= 1 && Number(typed.height) >= 1;
  const percent = PERCENTS.find((value) => next.x === value / 100 && next.y === value / 100);

  const show = (to: Scale) => {
    const size = scaledSize(base, to);
    setNext(to);
    setTyped({ width: String(size.width), height: String(size.height) });
  };

  function type(side: keyof Size, digits: string) {
    const value = Number(digits);
    if (!(value >= 1)) return setTyped({ ...typed, [side]: digits });
    const factor = value / base[side];
    if (locked) {
      const size = scaledSize(base, factor);
      setNext({ x: factor, y: factor });
      // The typed side stays as typed; the other follows.
      setTyped({ width: String(size.width), height: String(size.height), [side]: digits });
    } else {
      setNext(side === 'width' ? { ...next, x: factor } : { ...next, y: factor });
      setTyped({ ...typed, [side]: digits });
    }
  }

  function lock() {
    setLocked(!locked);
    // Locking takes the width as given.
    if (!locked) show({ x: next.x, y: next.x });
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
          value={typed.width}
          onChange={(digits) => type('width', digits)}
          className="flex-1"
        />
        <NumberField
          label="Height"
          prefix="H"
          value={typed.height}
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
        onChange={(value) => {
          if (value === null) return;
          setLocked(true);
          show({ x: value / 100, y: value / 100 });
        }}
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
