import { Check, LoaderCircle, type LucideIcon } from 'lucide-react';
import { useRef, useState } from 'react';

export interface Action {
  label: string;
  /** A quiet second line. */
  hint?: string;
  icon: LucideIcon;
  /** A returned promise shows the row as busy until it settles. */
  onClick: (trigger: HTMLElement) => unknown;
  disabled?: boolean;
  checked?: boolean;
}

interface Props {
  actions: Action[];
  /** Focuses the first row, for a list that replaces another. */
  autoFocus?: boolean;
}

export default function ActionList({ actions, autoFocus }: Props) {
  const [busy, setBusy] = useState<string>();
  // Set at once, so a double tap cannot start the same task twice.
  const running = useRef(false);

  function run(action: Action, trigger: HTMLElement) {
    if (running.current) return;
    const result = action.onClick(trigger);
    if (!(result instanceof Promise)) return;
    running.current = true;
    setBusy(action.label);
    void result.finally(() => {
      running.current = false;
      setBusy(undefined);
    });
  }

  return (
    <ul>
      {actions.map((action, index) => {
        const { label, hint, icon: Icon, disabled, checked } = action;
        const working = busy === label;
        return (
          <li key={label}>
            <button
              type="button"
              autoFocus={autoFocus && index === 0}
              onClick={(event) => run(action, event.currentTarget)}
              disabled={disabled || busy !== undefined}
              aria-busy={working || undefined}
              aria-pressed={checked}
              className="flex min-h-12 w-full items-center gap-4 rounded-xl px-3 text-left text-base transition hover:bg-surface-2 active:bg-surface-2 disabled:pointer-events-none disabled:not-aria-busy:opacity-40"
            >
              {working ? (
                <LoaderCircle size={20} className="animate-spin" aria-hidden />
              ) : (
                <Icon size={20} aria-hidden />
              )}
              <span className="flex-1">
                {label}
                {hint && <span className="block text-xs text-text-3">{hint}</span>}
              </span>
              {checked && <Check size={20} aria-hidden />}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
