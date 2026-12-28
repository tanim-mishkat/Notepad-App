import { CircleAlert } from 'lucide-react';
import type { HTMLAttributes } from 'react';

/** The icon marks it as an error without relying on colour. */
export default function ErrorText({
  children,
  className = '',
  ...rest
}: HTMLAttributes<HTMLParagraphElement>) {
  return (
    <p
      role="alert"
      className={`flex items-start gap-1.5 text-sm text-danger ${className}`}
      {...rest}
    >
      <CircleAlert size={16} className="mt-0.5 shrink-0" aria-hidden />
      {children}
    </p>
  );
}
