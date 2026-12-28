import { App } from '@capacitor/app';
import { isNative } from './env';

/** Android's Back button. While subscribed, the default behaviour is off. */
export function onBackButton(handler: () => void): () => void {
  if (!isNative) return () => {};
  const listener = App.addListener('backButton', handler);
  return () => void listener.then((handle) => handle.remove());
}

/** Sends the app to the background, keeping its state. Android only. */
export function exitApp(): void {
  if (isNative) App.minimizeApp().catch(() => {});
}
