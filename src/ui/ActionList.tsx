import { Check, type LucideIcon } from 'lucide-react';

export interface Action {
  label: string;
  /** A quiet second line. */
  hint?: string;
  icon: LucideIcon;
  onClick: (trigger: HTMLElement) => void;
  disabled?: boolean;
  checked?: boolean;
}

export default function ActionList({ actions }: { actions: Action[] }) {
  return (
    <ul>
      {actions.map(({ label, hint, icon: Icon, onClick, disabled, checked }) => (
        <li key={label}>
          <button
            type="button"
            onClick={(event) => onClick(event.currentTarget)}
            disabled={disabled}
            aria-pressed={checked}
            className="flex min-h-12 w-full items-center gap-4 rounded-xl px-3 text-left text-base transition hover:bg-surface-2 active:bg-surface-2 disabled:pointer-events-none disabled:opacity-40"
          >
            <Icon size={20} aria-hidden />
            <span className="flex-1">
              {label}
              {hint && <span className="block text-xs text-text-3">{hint}</span>}
            </span>
            {checked && <Check size={20} aria-hidden />}
          </button>
        </li>
      ))}
    </ul>
  );
}
