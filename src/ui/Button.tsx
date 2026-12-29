import { LoaderCircle } from 'lucide-react';
import type { ButtonHTMLAttributes } from 'react';

const VARIANTS = {
  // Off, it is no colour at all: a faded kind colour reads as that colour still.
  primary:
    'bg-accent text-inverse-text hover:opacity-90 aria-busy:opacity-40 disabled:not-aria-busy:bg-surface-2 disabled:not-aria-busy:text-text-3',
  secondary: 'bg-surface-2 text-text hover:bg-line disabled:opacity-40',
  ghost: 'hover:bg-surface-2 disabled:opacity-40',
  danger: 'bg-danger text-bg hover:opacity-90 disabled:opacity-40',
};

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: keyof typeof VARIANTS;
  loading?: boolean;
};

export default function Button({
  variant = 'primary',
  loading,
  disabled,
  className = '',
  children,
  ...rest
}: Props) {
  return (
    <button
      type="button"
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-5 text-sm font-semibold transition active:scale-[0.97] disabled:pointer-events-none ${VARIANTS[variant]} ${className}`}
      {...rest}
    >
      {loading && <LoaderCircle size={16} className="animate-spin" aria-hidden />}
      {children}
    </button>
  );
}
