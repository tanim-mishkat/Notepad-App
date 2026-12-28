const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];
const number = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
const relative = new Intl.RelativeTimeFormat('en', { style: 'short' });

export function formatBytes(bytes: number): string {
  const unit = bytes < 1 ? 0 : Math.min(Math.floor(Math.log2(bytes) / 10), UNITS.length - 1);
  return `${number.format(bytes / 1024 ** unit)} ${UNITS[unit]}`;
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
