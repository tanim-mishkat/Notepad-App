/** Opens a web or mail address outside the app. Native WebViews hand it to the system. */
export function openExternal(url: string): void {
  window.open(url, '_blank', 'noopener,noreferrer');
}
