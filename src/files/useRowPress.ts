import { useEffect, useRef, type MouseEvent, type PointerEvent } from 'react';
import { anchorAt, type Anchor } from '../ui/anchor';

const HOLD_MS = 500;
const SLOP_PX = 10;

/**
 * Releasing after a long press can still click whatever is now under the finger.
 * Swallows that one click.
 */
function swallowNextClick() {
  const stop = (event: Event) => {
    if (event.type === 'click') {
      event.preventDefault();
      event.stopPropagation();
    }
    window.removeEventListener('click', stop, true);
    window.removeEventListener('pointerdown', stop, true);
    window.removeEventListener('keydown', stop, true);
  };
  // A new press or key means the release produced no click.
  window.addEventListener('click', stop, true);
  window.addEventListener('pointerdown', stop, true);
  window.addEventListener('keydown', stop, true);
}

interface Options {
  /** Touch and pen. Without it a long press does nothing. */
  onLongPress?: () => void;
  /** Mouse and keyboard context menu. */
  onContextMenu?: (anchor: Anchor) => void;
}

export function useRowPress({ onLongPress, onContextMenu }: Options) {
  const timer = useRef(0);
  const press = useRef({ x: 0, y: 0, touch: false });
  const cancel = () => window.clearTimeout(timer.current);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  return {
    onPointerDown(event: PointerEvent) {
      const touch = event.pointerType !== 'mouse';
      press.current = { x: event.clientX, y: event.clientY, touch };
      cancel();
      if (!touch) return;
      timer.current = window.setTimeout(() => {
        // Even with no handler, a long press must not count as a tap on release.
        swallowNextClick();
        onLongPress?.();
      }, HOLD_MS);
    },
    onPointerMove({ clientX, clientY }: PointerEvent) {
      const { x, y } = press.current;
      if (Math.hypot(clientX - x, clientY - y) > SLOP_PX) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onPointerLeave: cancel,
    onContextMenu(event: MouseEvent<HTMLElement>) {
      // A touch long press also lands here: keep the browser's own menu away.
      if (press.current.touch) return event.preventDefault();
      if (!onContextMenu) return;
      event.preventDefault();
      event.currentTarget.querySelector<HTMLElement>('a, button')?.focus({ preventScroll: true });
      onContextMenu(anchorAt(event.clientX, event.clientY));
    },
  };
}
