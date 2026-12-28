const KB = 1000;
const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];
const relative = new Intl.RelativeTimeFormat('en', { style: 'short' });

/**
 * A size in thousands, as size limits and file managers count. Cut, never rounded up: a
 * file under a limit of "500 KB" reads under it, and reads the same wherever it is shown.
 */
export function formatBytes(bytes: number): string {
  let unit = 0;
  while (unit < UNITS.length - 1 && bytes >= KB ** (unit + 1)) unit++;
  // In whole tenths, so that no fraction is rounded on the way.
  const tenths = Math.floor((bytes * 10) / KB ** unit);
  const fine = unit > 0 && tenths < (unit === 1 ? 100 : 1000);
  return `${fine ? tenths / 10 : Math.floor(tenths / 10)} ${UNITS[unit]}`;
}

export function formatRelativeTime(time: number, now = Date.now()): string {
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return 'now';
  // Short style writes "min." and "hr."; drop the dot.
  if (minutes < 60) return relative.format(-minutes, 'minute').replace('.', '');
  if (minutes < 24 * 60) {
    return relative.format(-Math.floor(minutes / 60), 'hour').replace('.', '');
  }
  const date = new Date(time);
  return date.toLocaleDateString('en', {
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric',
  });
}
