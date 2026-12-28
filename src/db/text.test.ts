import { describe, expect, it } from 'vitest';
import { decodeText, storable } from './text';

const decode = (...bytes: number[]) => decodeText(new Uint8Array(bytes).buffer);

describe('decodeText', () => {
  it('reads UTF-8, with or without a BOM', () => {
    expect(decode(0xc3, 0xa9)).toBe('é');
    expect(decode(0xef, 0xbb, 0xbf, 0x68, 0x69)).toBe('hi');
  });

  it('reads UTF-16 in both byte orders', () => {
    expect(decode(0xff, 0xfe, 0x68, 0x00, 0xac, 0x20)).toBe('h€');
    expect(decode(0xfe, 0xff, 0x00, 0x68, 0x20, 0xac)).toBe('h€');
  });

  it('recognises UTF-16 without a BOM', () => {
    expect(decode(0x68, 0x00, 0x69, 0x00, 0xac, 0x20)).toBe('hi€');
    expect(decode(0x00, 0x68, 0x00, 0x69, 0x20, 0xac)).toBe('hi€');
  });

  it('drops stray NULs', () => {
    expect(decode(0x68, 0x00, 0x69, 0x21, 0x21, 0x21)).toBe('hi!!!');
    expect(decode(0xff, 0xfe, 0x68, 0x00, 0x00, 0x00)).toBe('h');
  });

  it('falls back to Windows-1252', () => {
    expect(decode(0x93, 0x63, 0x61, 0x66, 0xe9, 0x94)).toBe('“café”');
    expect(decode(0xef, 0xbb, 0xbf, 0xe9)).toBe('é');
  });

  it('reads an empty file', () => {
    expect(decode()).toBe('');
  });
});

it('storable removes only what the server refuses', () => {
  expect(storable('a\0b 😀 \ud83d! \ude00')).toBe('ab 😀 \ufffd! \ufffd');
});

it('keeps a UTF-8 text with a damaged byte as UTF-8', () => {
  const bytes = new TextEncoder().encode('বাংলা লেখা café');
  const damaged = Uint8Array.from([...bytes, 0xff, ...bytes]);
  expect(decodeText(damaged.buffer)).toBe('বাংলা লেখা café\ufffdবাংলা লেখা café');
});
