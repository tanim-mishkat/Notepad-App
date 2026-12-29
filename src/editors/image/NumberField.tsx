import type { InputHTMLAttributes, Ref } from 'react';
import { wholeNumber } from './output';

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value'> & {
  label: string;
  value: string;
  onChange: (digits: string) => void;
  /** A quiet mark before or after the number, such as W or KB. */
  prefix?: string;
  suffix?: string;
  /** What is kept of the typed text; whole numbers unless said otherwise. */
  clean?: (text: string) => string;
  ref?: Ref<HTMLInputElement>;
};

/** Whole numbers only, with the numeric keyboard on phones. */
export default function NumberField({
  label,
  value,
  onChange,
  prefix,
  suffix,
  clean = wholeNumber,
  className = '',
  ...rest
}: Props) {
  return (
    <label
      className={`flex h-11 min-w-0 items-center gap-2 rounded-xl border border-transparent bg-surface-2 px-3 transition hover:border-line has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent ${className}`}
    >
      {prefix && (
        <span aria-hidden className="text-sm text-text-3">
          {prefix}
        </span>
      )}
      <input
        aria-label={label}
        inputMode="numeric"
        autoComplete="off"
        enterKeyHint="done"
        value={value}
        // Typing replaces the number instead of adding to it.
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => onChange(clean(event.target.value))}
        className="w-full min-w-0 flex-1 bg-transparent text-base tabular-nums outline-none"
        {...rest}
      />
      {suffix && (
        <span aria-hidden className="text-sm text-text-3">
          {suffix}
        </span>
      )}
    </label>
  );
}
