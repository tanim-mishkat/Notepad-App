import { describe, expect, it } from 'vitest';
import type { OutFormat, Result } from './engine';
import {
  defaultFormat,
  defaultOptions,
  convertedName,
  editedName,
  formatSize,
  limitBytes,
  limitLabel,
  limitNote,
  LIMITS,
  toOutput,
  type OutputOptions,
} from './output';

const options = (changes: Partial<OutputOptions> = {}) => ({
  ...defaultOptions('jpeg'),
  ...changes,
});
const result = (size: number, scaled = false): Result => ({
  blob: new Blob([new Uint8Array(size)]),
  width: 1,
  height: 1,
  scaled,
});

describe('toOutput', () => {
  it('asks for a quality, or for a limit, never both', () => {
    expect(toOutput(options())).toEqual({ format: 'jpeg', quality: 0.82 });
    expect(toOutput(options({ format: 'webp', quality: 60 }))).toEqual({
      format: 'webp',
      quality: 0.6,
    });
    expect(toOutput(options({ limit: 500_000, quality: 60 }))).toEqual({
      format: 'jpeg',
      maxBytes: 500_000,
    });
  });

  it('asks a lossless format for no quality', () => {
    expect(toOutput(options({ format: 'png' }))).toEqual({ format: 'png' });
    expect(toOutput(options({ format: 'png', limit: 1000 }))).toEqual({
      format: 'png',
      maxBytes: 1000,
    });
  });

  it('reads a custom limit in kilobytes, and waits while it is not a size', () => {
    expect(toOutput(options({ limit: 'custom', customKb: '350' }))).toEqual({
      format: 'jpeg',
      maxBytes: 350_000,
    });
    for (const customKb of ['', ' ', '0', 'abc']) {
      expect(toOutput(options({ limit: 'custom', customKb }))).toBeNull();
    }
    expect(limitBytes(options({ limit: 'custom', customKb: '12' }))).toBe(12_000);
    expect(limitBytes(options())).toBeUndefined();
  });
});

describe('limits', () => {
  it('count in thousands, so a file under one passes however its reader counts', () => {
    expect(LIMITS).toEqual([200_000, 500_000, 1_000_000]);
    expect(LIMITS.map(limitLabel)).toEqual(['200 KB', '500 KB', '1 MB']);
    expect(limitLabel(350_000)).toBe('350 KB');
    expect(limitLabel(1_500_000)).toBe('1500 KB');
  });
});

describe('defaultFormat', () => {
  const all: OutFormat[] = ['jpeg', 'png', 'webp', 'avif'];

  it('keeps a format the device can write', () => {
    for (const format of all) expect(defaultFormat(format, all)).toBe(format);
  });

  it('turns photos into JPEG and everything else into PNG', () => {
    expect(defaultFormat('heic', all)).toBe('jpeg');
    expect(defaultFormat('avif', ['jpeg', 'png'])).toBe('jpeg');
    for (const format of ['gif', 'bmp', 'svg']) expect(defaultFormat(format, all)).toBe('png');
    expect(defaultFormat('webp', ['jpeg', 'png'])).toBe('png');
  });
});

describe('formatSize', () => {
  it('counts as the limits do and never rounds up, so under a limit reads under it', () => {
    expect(formatSize(0)).toBe('0 B');
    expect(formatSize(999)).toBe('999 B');
    expect(formatSize(1000)).toBe('1 KB');
    expect(formatSize(1499)).toBe('1.4 KB');
    expect(formatSize(497_961)).toBe('497 KB');
    expect(formatSize(499_999)).toBe('499 KB');
    expect(formatSize(500_000)).toBe('500 KB');
    expect(formatSize(999_999)).toBe('999 KB');
    expect(formatSize(1_000_000)).toBe('1 MB');
    expect(formatSize(3_456_789)).toBe('3.4 MB');
    expect(formatSize(250_000_000)).toBe('250 MB');
  });
});

describe('names', () => {
  it('marks an edited copy and takes the extension of its format', () => {
    expect(editedName('photo.png', 'jpeg')).toBe('photo (edited).jpg');
    expect(editedName('IMG_1.HEIC', 'webp')).toBe('IMG_1 (edited).webp');
    expect(editedName('no extension', 'png')).toBe('no extension (edited).png');
    expect(editedName('v1.2 final.jpeg', 'avif')).toBe('v1.2 final (edited).avif');
  });

  it('does not mark a copy twice', () => {
    expect(editedName('photo (edited).jpg', 'png')).toBe('photo (edited).png');
    expect(editedName('photo (edited) 3.jpg', 'jpeg')).toBe('photo (edited).jpg');
  });

  it('takes off only an extension that is one', () => {
    expect(editedName('Trip 1.5', 'jpeg')).toBe('Trip 1.5 (edited).jpg');
    expect(editedName('Dr. Smith', 'png')).toBe('Dr. Smith (edited).png');
    expect(convertedName('Trip 1.5', 'webp')).toBe('Trip 1.5.webp');
  });

  it('keeps the name of a picture that was only converted', () => {
    expect(convertedName('photo.png', 'jpeg')).toBe('photo.jpg');
    expect(convertedName('scan.JPEG', 'jpeg')).toBe('scan.jpg');
    expect(convertedName('photo (edited).jpg', 'avif')).toBe('photo (edited).avif');
  });
});

describe('limitNote', () => {
  it('says nothing about a result that is what was asked for', () => {
    expect(limitNote(result(100), { format: 'jpeg', quality: 0.8 })).toBeUndefined();
    expect(limitNote(result(100), { format: 'jpeg', maxBytes: 100 })).toBeUndefined();
    expect(limitNote(undefined, null)).toBeUndefined();
  });

  it('says when a limit made the picture smaller, or could not be met', () => {
    expect(limitNote(result(100, true), { format: 'jpeg', maxBytes: 100 })).toBe(
      'Made smaller to fit.',
    );
    expect(limitNote(result(2048, true), { format: 'png', maxBytes: 1000 })).toBe(
      'Cannot get under 1 KB.',
    );
  });
});
