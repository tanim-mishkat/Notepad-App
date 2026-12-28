import { useEffect, useRef } from 'react';

/** What Back closes, newest last. */
const stack: (() => void)[] = [];

export function useDismissable(active: boolean, dismiss: () => void) {
  const latest = useRef(dismiss);

  useEffect(() => {
    latest.current = dismiss;
  });

  useEffect(() => {
    if (!active) return;
    const entry = () => latest.current();
    stack.push(entry);
    return () => {
      stack.splice(stack.indexOf(entry), 1);
    };
  }, [active]);
}

/** Closes the newest open layer. False if there was none. */
export function dismissTop(): boolean {
  const top = stack.at(-1);
  top?.();
  return !!top;
}
