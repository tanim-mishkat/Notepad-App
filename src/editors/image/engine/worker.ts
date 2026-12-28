import { render } from './render';
import { toImageError, type ImageErrorCode, type Job, type Result } from './types';

/** `lock` is the name of a lock this worker holds while it lives, where locks exist. */
export type Reply = { lock: string | null } | { result: Result } | { error: ImageErrorCode };

const reply = (message: Reply) => self.postMessage(message);

self.onmessage = async ({ data }: MessageEvent<Job>) => {
  try {
    reply({ result: await render(data) });
  } catch (error) {
    reply({ error: toImageError(error).code });
  }
};
self.onmessageerror = () => reply({ error: 'unreadable' });

// The first reply tells apart a worker that cannot start from one that dies at work.
const lock = `image-worker-${Math.random()}`;
if (navigator.locks) {
  navigator.locks
    .request(lock, () => {
      reply({ lock });
      // Never released: the page gets the lock only when this worker is gone.
      return new Promise<never>(() => {});
    })
    .catch(() => reply({ lock: null }));
} else {
  reply({ lock: null });
}
