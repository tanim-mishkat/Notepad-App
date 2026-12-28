import { useRef, type KeyboardEvent } from 'react';

export interface Option<T> {
  value: T;
  label: string;
}

interface Props<T> {
  label: string;
  value: T;
  options: Option<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
}

const STEPS: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/** One choice out of a few, side by side. A radio group: one tab stop, arrows choose. */
export default function Segmented<T extends string | number | null>({
  label,
  value,
  options,
  onChange,
  disabled,
  className = '',
}: Props<T>) {
  const group = useRef<HTMLDivElement>(null);
  const current = options.findIndex((option) => option.value === value);

  function move(event: KeyboardEvent) {
    const step = STEPS[event.key];
    if (!step) return;
    event.preventDefault();
    const next = (Math.max(current, 0) + step + options.length) % options.length;
    onChange(options[next]!.value);
    group.current?.querySelectorAll('button')[next]?.focus();
  }

  return (
    <div
      ref={group}
      role="radiogroup"
      aria-label={label}
      onKeyDown={move}
      className={`grid auto-cols-fr grid-flow-col gap-1.5 ${className}`}
    >
      {options.map((option, index) => (
        <button
          key={String(option.value)}
          type="button"
          role="radio"
          aria-checked={index === current}
          disabled={disabled}
          tabIndex={index === Math.max(current, 0) ? 0 : -1}
          onClick={() => onChange(option.value)}
          className="min-h-11 min-w-0 truncate rounded-xl border border-line px-0.5 text-sm font-medium tabular-nums transition hover:bg-surface-2 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-40 aria-checked:border-accent aria-checked:bg-accent/15 aria-checked:text-accent"
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
