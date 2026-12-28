/** What a desktop menu opens against: a trigger's rect, or a zero-width pointer position. */
export interface Anchor {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export function anchorFrom(trigger: HTMLElement): Anchor {
  // Safari does not focus clicked buttons; focus must have somewhere to return to.
  trigger.focus({ preventScroll: true });
  return trigger.getBoundingClientRect();
}

export const anchorAt = (x: number, y: number): Anchor => ({
  top: y,
  bottom: y,
  left: x,
  right: x,
});

const EDGE = 8;
const GAP = 4;
const clamp = (value: number, max: number) => Math.max(EDGE, Math.min(value, max));

/** Below the trigger with right edges aligned, or at the pointer; kept inside the viewport. */
export function placeMenu(menu: HTMLElement, anchor: Anchor) {
  const { offsetWidth: width, offsetHeight: height } = menu;
  const pointer = anchor.left === anchor.right;
  let top = anchor.bottom + (pointer ? 0 : GAP);
  // Excludes the scrollbar gutter.
  const viewport = document.documentElement.clientWidth;
  if (top + height > window.innerHeight - EDGE) top = anchor.top - height - (pointer ? 0 : GAP);
  const left = pointer ? anchor.left : anchor.right - width;
  menu.style.left = `${clamp(left, viewport - width - EDGE)}px`;
  menu.style.top = `${clamp(top, window.innerHeight - height - EDGE)}px`;
}
