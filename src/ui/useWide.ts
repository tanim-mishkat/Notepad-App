import { useSyncExternalStore } from 'react';

const MD = '(min-width: 48rem)';

function subscribe(changed: () => void) {
  const query = window.matchMedia?.(MD);
  query?.addEventListener('change', changed);
  return () => query?.removeEventListener('change', changed);
}

/** Whether the screen is `md` wide or more: for what changes its place in the page there. */
export const useWide = () =>
  useSyncExternalStore(subscribe, () => !!window.matchMedia?.(MD).matches);
