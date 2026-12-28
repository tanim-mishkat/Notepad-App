const REPLY_MS = 60_000;
/** The slowest upload worth waiting for: about 50 kB/s. */
const UPLOAD_BYTES_PER_MS = 50;

function sizeOf(body: BodyInit | null | undefined): number {
  if (typeof body === 'string') return body.length;
  if (body instanceof Blob) return body.size;
  if (!(body instanceof FormData)) return 0;
  let size = 0;
  body.forEach((value) => {
    size += typeof value === 'string' ? value.length : value.size;
  });
  return size;
}

/**
 * A `fetch` that gives up when nothing arrives for `replyMs` (plus time to send the body), or
 * when `stop` aborts. Slow transfers go on as long as they make progress.
 */
export function createFetch(stop?: AbortSignal, replyMs = REPLY_MS): typeof fetch {
  return async (input, init) => {
    const controller = new AbortController();
    const abort = () => controller.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const allow = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(abort, ms);
    };

    if (stop?.aborted) abort();
    stop?.addEventListener('abort', abort);
    try {
      allow(replyMs + sizeOf(init?.body) / UPLOAD_BYTES_PER_MS);
      const response = await fetch(input, { ...init, signal: controller.signal });
      if (!response.body) return response;

      // The body is read here, so a transfer that stalls half-way is caught too.
      const reader = response.body.getReader();
      const chunks: BlobPart[] = [];
      for (;;) {
        allow(replyMs);
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
      }
      const { status, statusText, headers } = response;
      return new Response(new Blob(chunks), { status, statusText, headers });
    } finally {
      clearTimeout(timer);
      stop?.removeEventListener('abort', abort);
    }
  };
}
