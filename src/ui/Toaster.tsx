import { useEffect } from 'react';
import Button from './Button';
import { dismissToast, useToast } from './toast';

export default function Toaster() {
  const current = useToast((state) => state.current);

  useEffect(() => {
    if (!current) return;
    const timer = setTimeout(dismissToast, current.action ? 6000 : 4000);
    return () => clearTimeout(timer);
  }, [current]);

  return (
    <div
      role="status"
      className="pointer-events-none fixed inset-x-0 bottom-[calc(var(--tabbar)+var(--toast-lift,0px)+0.75rem)] z-30 flex justify-center px-4"
    >
      {current && (
        <div
          key={current.id}
          className={`pointer-events-auto flex min-h-13 w-full max-w-sm items-center gap-2 rounded-xl border border-line bg-surface-2 py-1 pl-4 text-sm shadow-float transition starting:translate-y-2 starting:opacity-0 ${
            current.action ? 'pr-1' : 'pr-4'
          }`}
        >
          <span className="flex-1">{current.message}</span>
          {current.action && (
            <Button
              variant="ghost"
              onClick={() => {
                current.action?.run();
                dismissToast();
              }}
            >
              {current.action.label}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
