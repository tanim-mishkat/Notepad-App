import { processImage } from '../editors/image/engine';
import type { Convert } from './registry';

/** Any image the engine reads, re-encoded at the default quality. */
export const imageTo =
  (to: 'jpg' | 'png' | 'webp' | 'avif'): Convert =>
  async (input) =>
    (await processImage(input, {}, { format: to === 'jpg' ? 'jpeg' : to })).blob;
