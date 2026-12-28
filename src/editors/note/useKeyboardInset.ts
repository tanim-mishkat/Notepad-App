import { useSyncExternalStore } from 'react';

function subscribe(onChange: () => void) {
  const viewport = window.visualViewport;
  viewport?.addEventListener('resize', onChange);
  viewport?.addEventListener('scroll', onChange);
  return () => {
    viewport?.removeEventListener('resize', onChange);
    viewport?.removeEventListener('scroll', onChange);
  };
}

function inset() {
  const viewport = window.visualViewport;
  // Pinch zoom shrinks the visual viewport too; only the keyboard should count.
  if (!viewport || viewport.scale > 1.01) return 0;
  return Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop));
}

/** Height the on-screen keyboard covers at the bottom of the layout. */
export const useKeyboardInset = () => useSyncExternalStore(subscribe, inset);
