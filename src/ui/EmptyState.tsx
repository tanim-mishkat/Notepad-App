import type { ReactNode } from 'react';

export default function EmptyState({
  message,
  children,
}: {
  message: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-4 px-4 py-16 text-center">
      <p className="text-sm text-text-2">{message}</p>
      {children}
    </div>
  );
}
