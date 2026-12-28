import { useEffect } from 'react';
import { navigate } from 'wouter/use-browser-location';
import { exitApp, onBackButton } from '../platform';
import { dismissTop } from '../ui/dismiss';

const ROOT_TABS = ['/', '/files', '/settings'];

/** Closes a sheet or selection, else goes back, else leaves the app from a root tab. */
function back() {
  if (dismissTop()) return;
  if ((history.state as { inApp?: boolean } | null)?.inApp) history.back();
  else if (ROOT_TABS.includes(location.pathname)) exitApp();
  else navigate('/', { replace: true });
}

export function useAndroidBack() {
  useEffect(() => onBackButton(back), []);
}
