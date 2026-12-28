/** A `navigator.locks` for tests: Node and jsdom have none. Returns its uninstaller. */
export function installFakeLocks() {
  const requests: string[] = [];
  const queues = new Map<string, Promise<unknown>>();
  const locks = {
    request<T>(name: string, task: () => Promise<T>): Promise<T> {
      requests.push(name);
      const result = (queues.get(name) ?? Promise.resolve()).then(task);
      queues.set(
        name,
        result.catch(() => undefined),
      );
      return result;
    },
  };
  Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
  return {
    requests,
    uninstall: () => Reflect.deleteProperty(navigator, 'locks'),
  };
}
