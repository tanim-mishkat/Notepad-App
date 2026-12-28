import { describe, expect, it } from 'vitest';
import { formatBytes } from './format';

describe('formatBytes', () => {
  it('counts in thousands, as size limits do', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(999)).toBe('999 B');
    expect(formatBytes(1000)).toBe('1 KB');
    expect(formatBytes(1024)).toBe('1 KB');
    expect(formatBytes(1_000_000)).toBe('1 MB');
    expect(formatBytes(1_048_576)).toBe('1 MB');
    expect(formatBytes(50 * 1024 * 1024)).toBe('52.4 MB');
    expect(formatBytes(1_500_000_000)).toBe('1.5 GB');
    expect(formatBytes(64_000_000_000)).toBe('64 GB');
    expect(formatBytes(2_000_000_000_000)).toBe('2 TB');
  });

  it('never rounds up, so a file under a limit reads under it', () => {
    expect(formatBytes(1499)).toBe('1.4 KB');
    expect(formatBytes(1999)).toBe('1.9 KB');
    expect(formatBytes(9999)).toBe('9.9 KB');
    expect(formatBytes(199_999)).toBe('199 KB');
    expect(formatBytes(497_961)).toBe('497 KB');
    expect(formatBytes(499_999)).toBe('499 KB');
    expect(formatBytes(500_000)).toBe('500 KB');
    expect(formatBytes(999_999)).toBe('999 KB');
    expect(formatBytes(3_456_789)).toBe('3.4 MB');
    expect(formatBytes(99_999_999)).toBe('99.9 MB');
    expect(formatBytes(250_000_000)).toBe('250 MB');
  });

  it('keeps a tenth as it is, whatever the arithmetic of fractions makes of it', () => {
    for (let tenths = 10; tenths < 1000; tenths++) {
      expect(formatBytes(tenths * 100_000)).toBe(`${tenths / 10} MB`);
    }
  });
});
