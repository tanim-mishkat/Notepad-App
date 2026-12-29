import {
  Circle,
  Minus,
  MoveUpRight,
  Plus,
  Slash,
  Square,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import IconButton from '../../ui/IconButton';
import { SHAPES, step, type ShapeKind } from './markup';
import type { Options } from './useMarkup';

const SHAPE_ICONS: Record<ShapeKind, LucideIcon> = {
  rect: Square,
  ellipse: Circle,
  line: Slash,
  arrow: MoveUpRight,
};

const CHOICE =
  'grid h-10 shrink-0 place-items-center rounded-xl text-text-2 transition hover:bg-surface-2 active:scale-[0.94] aria-disabled:opacity-40 aria-pressed:text-accent';

interface Props {
  options: Options;
  /** Said where there is nothing to choose. */
  hint: string;
  busy: boolean;
  onColour: (value: string) => void;
  onWeight: (by: 1 | -1) => void;
  onShape: (kind: ShapeKind) => void;
  onDelete: () => void;
}

/** What can be chosen for the mark or the tool in hand: its ink, its size, and its end. */
export default function MarkOptions({
  options,
  hint,
  busy,
  onColour,
  onWeight,
  onShape,
  onDelete,
}: Props) {
  const { inks, color, weight, shape, mark } = options;
  if (!inks && !weight && !shape && !mark) {
    return <p className="min-w-0 flex-1 truncate px-2 text-sm text-text-2 tabular-nums">{hint}</p>;
  }
  const [less, more] = weight?.of === 'size' ? ['Smaller', 'Larger'] : ['Thinner', 'Thicker'];
  const end = (by: 1 | -1) => !weight || step(weight.steps, weight.value, by) === weight.value;
  return (
    <div className="flex min-w-0 flex-1 items-center">
      {shape && (
        <div role="group" aria-label="Shape" className="flex">
          {SHAPES.map(({ value, label }) => {
            const Icon = SHAPE_ICONS[value];
            return (
              <button
                key={value}
                type="button"
                aria-label={label}
                title={label}
                aria-pressed={value === shape}
                className={`${CHOICE} w-11 aria-pressed:bg-accent/15`}
                onClick={() => onShape(value)}
              >
                <Icon size={20} aria-hidden />
              </button>
            );
          })}
        </div>
      )}
      {inks && (
        <div role="group" aria-label="Colour" className="flex">
          {inks.map((ink) => (
            <button
              key={ink.value}
              type="button"
              aria-label={ink.name}
              title={ink.name}
              aria-pressed={ink.value === color}
              aria-disabled={busy || undefined}
              className={`${CHOICE} group w-9`}
              onClick={() => busy || onColour(ink.value)}
            >
              {/* The ink itself: the colour that goes into the file. */}
              <span
                className="size-5.5 rounded-full ring-1 ring-text-3 outline-offset-2 outline-text group-aria-pressed:outline-2"
                style={{ background: ink.value }}
              />
            </button>
          ))}
        </div>
      )}
      {weight && (
        <div
          role="group"
          aria-label={`${weight.of === 'size' ? 'Size' : 'Width'}, ${+weight.value.toFixed(1)} points`}
          className="flex items-center"
        >
          <button
            type="button"
            aria-label={less}
            title={less}
            aria-disabled={busy || end(-1) || undefined}
            className={`${CHOICE} w-10`}
            onClick={() => busy || onWeight(-1)}
          >
            <Minus size={18} aria-hidden />
          </button>
          <span className="hidden w-11 text-center text-sm text-text-2 tabular-nums min-[390px]:block">
            {+weight.value.toFixed(1)} pt
          </span>
          <button
            type="button"
            aria-label={more}
            title={more}
            aria-disabled={busy || end(1) || undefined}
            className={`${CHOICE} w-10`}
            onClick={() => busy || onWeight(1)}
          >
            <Plus size={18} aria-hidden />
          </button>
        </div>
      )}
      {mark && (
        <IconButton
          icon={Trash2}
          label="Delete"
          aria-disabled={busy || undefined}
          className="ml-auto aria-disabled:opacity-40"
          onClick={() => busy || onDelete()}
        />
      )}
    </div>
  );
}
