import type { LucideIcon } from 'lucide-react';
import type { ButtonHTMLAttributes } from 'react';

type Props = ButtonHTMLAttributes<HTMLButtonElement> & { icon: LucideIcon; label: string };

export default function IconButton({ icon: Icon, label, className = '', ...rest }: Props) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`grid size-11 shrink-0 place-items-center rounded-xl text-text transition hover:bg-surface-2 active:scale-[0.94] active:bg-surface-2 aria-expanded:scale-[0.94] aria-expanded:bg-text/15 disabled:pointer-events-none disabled:opacity-40 ${className}`}
      {...rest}
    >
      <Icon size={22} aria-hidden />
    </button>
  );
}
