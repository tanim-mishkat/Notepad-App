import { useState } from 'react';
import { anchorFrom, type Anchor } from './anchor';

/** Open state for a sheet that becomes an anchored menu on desktop. */
export function useMenu() {
  const [state, setState] = useState<{ open: boolean; anchor: Anchor | null }>({
    open: false,
    anchor: null,
  });
  return {
    ...state,
    show: (trigger: HTMLElement) => setState({ open: true, anchor: anchorFrom(trigger) }),
    // The anchor stays, so the menu does not jump while it closes.
    hide: () => setState((current) => ({ ...current, open: false })),
  };
}
