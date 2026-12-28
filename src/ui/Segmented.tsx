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

/**
 * One choice out of a few, as one track divided by hairlines. The chosen part takes the
 * colour of the file kind it is in, and the plain inverse outside any, where the focus ring
 * is drawn in the inverse's own text colour to show on it. A radio group: one tab stop,
 * arrows choose.
 */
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
      className={`grid auto-cols-fr grid-flow-col overflow-hidden rounded-xl border border-line ${className}`}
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
          className="min-h-11 min-w-0 truncate border-l border-line px-1 text-sm font-medium text-text-2 tabular-nums transition-colors first:border-l-0 hover:bg-surface-2 focus-visible:-outline-offset-2 disabled:pointer-events-none disabled:opacity-40 aria-checked:bg-inverse aria-checked:text-inverse-text aria-checked:focus-visible:-outline-offset-4 aria-checked:focus-visible:outline-inverse-text in-data-kind:aria-checked:bg-accent/15 in-data-kind:aria-checked:text-accent in-data-kind:aria-checked:focus-visible:-outline-offset-2 in-data-kind:aria-checked:focus-visible:outline-accent max-[21rem]:text-xs"
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
