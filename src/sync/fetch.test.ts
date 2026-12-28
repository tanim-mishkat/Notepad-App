// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { createFetch } from './fetch';

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The network: `respond` gets the signal, which rejects the request when aborted. */
function stubFetch(respond: (signal: AbortSignal) => Promise<Response>) {
  vi.stubGlobal('fetch', (_: unknown, init: RequestInit) => {
    const signal = init.signal!;
    return Promise.race([
      respond(signal),
      new Promise((_, reject) => {
        if (signal.aborted) reject(signal.reason);
        signal.addEventListener('abort', () => reject(signal.reason));
      }),
    ]);
  });
}

const hang = () => new Promise<never>(() => undefined);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A body that sends one chunk per `gap`, and then ends or hangs. */
const body = (signal: AbortSignal, chunks: number, gap: number, ends: boolean) =>
  new ReadableStream<Uint8Array>({
    start(stream) {
      signal.addEventListener('abort', () => stream.error(signal.reason));
    },
    async pull(stream) {
      await wait(gap);
      if (signal.aborted) return;
      if (chunks-- > 0) stream.enqueue(new TextEncoder().encode('x'));
      else if (ends) stream.close();
      else await hang();
    },
  });

it('passes the response on', async () => {
  stubFetch(async () => Response.json({ a: 1 }, { status: 201, headers: { 'x-y': 'z' } }));
  const response = await createFetch()('http://x');
  expect(response.status).toBe(201);
  expect(response.headers.get('x-y')).toBe('z');
  expect(await response.json()).toEqual({ a: 1 });

  stubFetch(async () => new Response(null, { status: 204 }));
  expect((await createFetch()('http://x')).status).toBe(204);
});

it('gives up on a server that does not answer', async () => {
  stubFetch(hang);
  await expect(createFetch(undefined, 20)('http://x')).rejects.toThrow('aborted');
});

it('allows more time for a large upload', async () => {
  stubFetch(async () => {
    await wait(60);
    return new Response('ok');
  });
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(20_000)]));
  const send = createFetch(undefined, 20);
  expect((await send('http://x', { body: form })).ok).toBe(true);
  await expect(send('http://x', { body: 'small' })).rejects.toThrow('aborted');
});

it('lets a slow download go on, but not a stalled one', async () => {
  stubFetch(async (signal) => new Response(body(signal, 6, 20, true)));
  const response = await createFetch(undefined, 70)('http://x');
  expect(await response.text()).toBe('xxxxxx');

  stubFetch(async (signal) => new Response(body(signal, 2, 5, false)));
  await expect(createFetch(undefined, 70)('http://x')).rejects.toThrow('aborted');
});

it('ends requests when stopped, and starts no new ones', async () => {
  stubFetch(hang);
  const stop = new AbortController();
  const request = createFetch(stop.signal)('http://x');
  stop.abort();
  await expect(request).rejects.toThrow('aborted');
  await expect(createFetch(stop.signal)('http://x')).rejects.toThrow('aborted');
});
