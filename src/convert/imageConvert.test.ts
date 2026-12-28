import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ImageError } from '../editors/image/engine/types';
import { convert, formatLabel, formatOf, targetsFor } from './registry';
import registrySource from './registry.ts?raw';

const processImage = vi.hoisted(() => vi.fn());
vi.mock('../editors/image/engine', () => ({ processImage }));

const MIME: Record<string, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif',
};

beforeEach(() => {
  processImage.mockReset();
  processImage.mockImplementation(async (_, __, { format }: { format: string }) => ({
    blob: new Blob(['x'], { type: MIME[format] }),
  }));
});

describe('image conversions', () => {
  it.each(['jpg', 'jpeg', 'jfif', 'png', 'webp', 'avif', 'gif', 'bmp', 'svg', 'heic', 'heif'])(
    'turns %s into every other image format',
    (extension) => {
      const from = formatOf(`a.${extension}`);
      const images = ['jpg', 'png', 'webp', 'avif'].filter((to) => to !== from);
      expect(targetsFor(from)).toEqual([...images, 'pdf']);
    },
  );

  it.each([
    ['photo.HEIC', 'jpg', 'jpeg', 'photo.jpg'],
    ['shot.jpeg', 'png', 'png', 'shot.png'],
    ['old.JFIF', 'webp', 'webp', 'old.webp'],
    ['logo.svg', 'webp', 'webp', 'logo.webp'],
    ['a.b.gif', 'avif', 'avif', 'a.b.avif'],
  ])('makes %s into %s', async (name, to, format, result) => {
    const input = new File(['in'], name);
    const file = await convert(input, to);
    expect([file.name, file.type]).toEqual([result, MIME[format]]);
    expect(processImage).toHaveBeenCalledWith(input, {}, { format });
  });

  it('passes on that the device cannot write a format', async () => {
    processImage.mockRejectedValue(new ImageError('unsupported'));
    await expect(convert(new File(['in'], 'a.png'), 'avif')).rejects.toMatchObject({
      name: 'ImageError',
      message: 'Image format not supported on this device',
    });
  });

  it('names the formats', () => {
    expect(['jpg', 'png', 'webp', 'avif', 'heic'].map(formatLabel)).toEqual([
      'JPEG',
      'PNG',
      'WebP',
      'AVIF',
      'HEIC',
    ]);
  });

  it('reaches the engine only through a lazy module', () => {
    expect(registrySource).not.toContain('editors/');
    const mentions = registrySource.match(/.{7}'\.\/imageConvert'/g);
    expect(mentions).toEqual(["import('./imageConvert'"]);
  });
});
