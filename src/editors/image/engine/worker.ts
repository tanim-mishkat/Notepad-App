import { render } from './render';
import { toImageError, type ImageErrorCode, type Job, type Result } from './types';

export type Reply = 'ready' | { result: Result } | { error: ImageErrorCode };

const reply = (message: Reply) => self.postMessage(message);

self.onmessage = async ({ data }: MessageEvent<Job>) => {
  try {
    reply({ result: await render(data) });
  } catch (error) {
    reply({ error: toImageError(error).code });
  }
};

// Tells apart a worker that cannot start from one that dies at work.
reply('ready');
