import { abortError, throwIfAborted } from '../../image/engine/types';
import { toPdfError } from './types';

/** Settles when the last job has: two large documents at once can exhaust a phone. */
let queue = Promise.resolve();

/** Jobs run one after another, in the order asked for. */
export function enqueue<T>(job: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    // Rejects at once, waiting or running; the job stops at its next step.
    const abort = () => reject(abortError());
    signal?.addEventListener('abort', abort);
    queue = queue.then(async () => {
      try {
        if (!signal?.aborted) resolve(await job());
      } catch (error) {
        reject(toPdfError(error));
      } finally {
        signal?.removeEventListener('abort', abort);
      }
    });
  });
}

/** Lets other work run, without a timer or a frame: a hidden tab holds both back. */
export const nextTurn = () =>
  new Promise<void>((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(0);
  });

let yielded = 0;

/** Between pages: lets the screen draw now and then, and ends an aborted job. */
export async function breathe(signal?: AbortSignal) {
  if (performance.now() - yielded > 30) {
    await nextTurn();
    yielded = performance.now();
  }
  throwIfAborted(signal);
}
