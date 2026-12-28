let tail: Promise<unknown> = Promise.resolve();

/** One holder at a time across all tabs, which share one database. */
export function withSyncLock<T>(task: () => Promise<T>): Promise<T> {
  if (globalThis.navigator?.locks) {
    return navigator.locks.request('notepad-sync', task) as Promise<T>;
  }
  const result = tail.then(task);
  tail = result.catch(() => undefined);
  return result;
}
