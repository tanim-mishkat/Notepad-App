import type { AroundNavHandler } from 'wouter';
import { navigate } from 'wouter/use-browser-location';

/** Marks history entries created inside the app, so Back never leaves it. */
export const aroundNav: AroundNavHandler = (go, to, options) =>
  go(to, { ...options, state: options?.replace ? history.state : { inApp: true } });

export const goBack = (fallback: string) => {
  if ((history.state as { inApp?: boolean } | null)?.inApp) history.back();
  else navigate(fallback, { replace: true });
};
