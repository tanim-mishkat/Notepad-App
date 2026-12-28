import { Check, LoaderCircle, type LucideIcon } from 'lucide-react';
import { useRef, useState } from 'react';
import type { Kind } from '../db/types';
import KindGlyph from './KindGlyph';

export interface Action {
  label: string;
  /** A quiet second line. */
  hint?: string;
  icon?: LucideIcon;
  /** Shows this kind's glyph instead of an icon. */
  kind?: Kind;
  /** A returned promise shows the row as busy until it settles. */
  onClick: (trigger: HTMLElement) => unknown;
  disabled?: boolean;
  checked?: boolean;
}

export default function ActionList({ actions }: { actions: Action[] }) {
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
      {actions.map((action) => {
        const { label, hint, icon: Icon, kind, disabled, checked } = action;
        const working = busy === label;
        const spinner = <LoaderCircle size={20} className="animate-spin" aria-hidden />;
        return (
          <li key={label}>
            <button
              type="button"
              onClick={(event) => run(action, event.currentTarget)}
              disabled={disabled || busy !== undefined}
              aria-busy={working || undefined}
              aria-pressed={checked}
              className="flex min-h-12 w-full items-center gap-4 rounded-xl px-3 text-left text-base transition hover:bg-surface-2 active:bg-surface-2 disabled:pointer-events-none disabled:not-aria-busy:opacity-40"
            >
              {kind ? (
                working ? (
                  <span className="grid size-9 shrink-0 place-items-center">{spinner}</span>
                ) : (
                  <KindGlyph kind={kind} />
                )
              ) : working ? (
                spinner
              ) : (
                Icon && <Icon size={20} aria-hidden />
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
