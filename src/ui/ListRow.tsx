import type { HTMLAttributes, ReactNode } from 'react';
import { Link } from 'wouter';

interface Props extends Omit<HTMLAttributes<HTMLLIElement>, 'title' | 'onSelect'> {
  glyph: ReactNode;
  title: string;
  meta?: ReactNode;
  /** Decoration inside the clickable area. */
  trailing?: ReactNode;
  /** Separate control beside the clickable area. */
  action?: ReactNode;
  selected?: boolean;
  /** Looks selected without being part of a selection, while its menu is open. */
  held?: boolean;
  href?: string;
  tall?: boolean;
  onSelect?: (trigger: HTMLElement) => void;
}

export default function ListRow({
  glyph,
  title,
  meta,
  trailing,
  action,
  selected,
  held,
  href,
  tall,
  onSelect,
  ...rest
}: Props) {
  const className = `flex min-w-0 flex-1 items-center gap-3 pl-4 text-left focus-visible:outline-offset-[-2px] active:bg-surface-2 ${
    action ? 'pr-1' : 'pr-4'
  } ${tall ? 'min-h-16' : 'min-h-14'}`;
  const marked = selected || held;
  const content = (
    <>
      {glyph}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-base">{title}</span>
        {meta && (
          // The tint of a selected row needs the stronger grey to stay readable.
          <span
            className={`block truncate text-xs tabular-nums ${marked ? 'text-text-2' : 'text-text-3'}`}
          >
            {meta}
          </span>
        )}
      </span>
      {trailing}
    </>
  );

  return (
    <li
      className={`flex items-stretch border-b border-line select-none last:border-b-0 [-webkit-touch-callout:none] ${
        marked ? 'bg-[color-mix(in_srgb,var(--accent)_12%,transparent)]' : 'hover:bg-surface-2'
      }`}
      {...rest}
    >
      {href ? (
        <Link href={href} className={className} draggable={false}>
          {content}
        </Link>
      ) : (
        <button
          type="button"
          className={className}
          aria-pressed={selected}
          onClick={(event) => onSelect?.(event.currentTarget)}
        >
          {content}
        </button>
      )}
      {action && <span className="flex items-center pr-2">{action}</span>}
    </li>
  );
}
