import { useCallback, useRef } from 'react';

/** Ignores calls made while an earlier one is still running, such as a double tap. */
export function useSingleFlight() {
  const busy = useRef(false);
  return useCallback(async (task: () => unknown) => {
    if (busy.current) return;
    busy.current = true;
    try {
      await task();
    } finally {
      busy.current = false;
    }
  }, []);
}
