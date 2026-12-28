import { StatusBar, Style } from '@capacitor/status-bar';
import { isNative } from './env';

/** Keeps status bar icons readable on the app background. */
export function setSystemBars(dark: boolean): void {
  // Style.Dark means light icons, for a dark background.
  if (isNative) StatusBar.setStyle({ style: dark ? Style.Dark : Style.Light }).catch(() => {});
}
