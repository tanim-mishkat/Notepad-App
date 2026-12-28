// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { layoutLines, wrapText } from './lineLayout';
import { textDirection } from './shared';

// Every character is 1 wide.
const count = (text: string) => [...text].length;

describe('wrapText', () => {
  it('breaks between words and drops the space at the break', () => {
    expect(wrapText('one two three four', 9, count)).toEqual(['one two', 'three', 'four']);
  });

  it('keeps punctuation with its word', () => {
    expect(wrapText('say (yes), please.', 7, count)).toEqual(['say', '(yes),', 'please.']);
  });

  it('cuts a word that is longer than the line', () => {
    expect(wrapText('ab abcdefghij', 4, count)).toEqual(['ab', 'abcd', 'efgh', 'ij']);
  });

  it('keeps emoji and combining marks whole', () => {
    expect(wrapText('👨‍👩‍👧👨‍👩‍👧', 5, count)).toEqual(['👨‍👩‍👧', '👨‍👩‍👧']);
  });

  it('cuts an over-long word of emoji between them, never inside one', () => {
    // Seven code points would end a line in the middle of the second family.
    expect(wrapText('👨‍👩‍👧👨‍👩‍👧👨‍👩‍👧', 12, count)).toEqual(['👨‍👩‍👧👨‍👩‍👧', '👨‍👩‍👧']);
    expect(wrapText('👨‍👩‍👧👨‍👩‍👧', 7, count)).toEqual(['👨‍👩‍👧', '👨‍👩‍👧']);
  });

  it('keeps leading indentation and empty lines', () => {
    expect(wrapText('    code', 20, count)).toEqual(['    code']);
    expect(wrapText('', 20, count)).toEqual(['']);
    expect(wrapText('   ', 20, count)).toEqual(['']);
  });

  it.each([
    ['Chinese', '我们今天去公园散步然后回家吃饭'],
    ['Thai', 'สวัสดีครับวันนี้อากาศดีมาก'],
  ])('breaks %s, which has no spaces', (_, text) => {
    const lines = wrapText(text, 8, count);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join('')).toBe(text);
    for (const line of lines) expect(count(line)).toBeLessThanOrEqual(8);
  });
});

describe('textDirection', () => {
  it('follows the first letter', () => {
    expect(textDirection('مرحبا world')).toBe('rtl');
    expect(textDirection('12. (שלום)')).toBe('rtl');
    expect(textDirection('Hello مرحبا')).toBe('ltr');
    expect(textDirection('123 🎉')).toBe('ltr');
  });
});

describe('layoutLines', () => {
  const layout = (text: string, options = {}) =>
    layoutLines({ text, width: 40, size: 10, ...options }, count);

  it('wraps each hard line and keeps the pitch of the vector text', () => {
    const lines = layout(`${'word '.repeat(12)}\nlast`);
    expect(lines.map((line) => line.text)).toEqual([
      'word word word word word word word word',
      'word word word word',
      'last',
    ]);
    for (const line of lines)
      expect(line).toMatchObject({ x: 0, rtl: false, height: expect.closeTo(14.06) });
  });

  it('starts a right-to-left line at the right, each hard line on its own', () => {
    const [first, second] = layout('مرحبا\nHello');
    expect(first).toMatchObject({ x: 40, rtl: true });
    expect(second).toMatchObject({ x: 0, rtl: false });
  });

  it('pads a code block and keeps it left-to-right', () => {
    const [first, middle, last] = layout('שלום\n  b\nc', { code: true, size: 9 });
    expect(first).toMatchObject({ x: 8, rtl: false });
    expect(first.height - middle.height).toBeCloseTo(4);
    expect(last.height - middle.height).toBeCloseTo(2);
    expect(middle.text).toBe('  b');
  });

  it('gives an empty block one line', () => {
    expect(layout('')).toHaveLength(1);
  });
});
