import { describe, expect, it, vi } from 'vitest';
import type { TextItem } from './engine';
import { findIn, firstFrom, flatten, fold, hitParts, indexPage, runFind, step } from './find';
import { partBox } from './textLayer';

const item = (text: string, x: number, y: number, more: Partial<TextItem> = {}): TextItem => ({
  text,
  x,
  y,
  width: text.length * 6,
  height: 12,
  angle: 0,
  dir: 'ltr',
  endOfLine: false,
  ...more,
});

describe('fold', () => {
  it('drops case, accents, ligatures and extra white space', () => {
    expect(fold('Crème  BRÛLÉE')).toBe('creme brulee');
    expect(fold('ﬁnal o\ufb03ce')).toBe('final office');
    expect(fold('a\n\tb')).toBe('a b');
    expect(fold('Ελληνικά')).toBe('ελληνικα');
  });

  it('reads the Arabic letters a font gives as the ones a reader types', () => {
    // Heh doachashmee, Farsi yeh, alef maksura and keheh.
    expect(fold('القا\u06beرة')).toBe(fold('القاهرة'));
    expect(fold('عرب\u06cc')).toBe(fold('عربي'));
    expect(fold('عل\u0649')).toBe(fold('علي'));
    expect(fold('\u06a9تاب')).toBe(fold('كتاب'));
    // Vowel marks and the forms of a letter are no difference either.
    expect(fold('عَرَبِيّ')).toBe('عربي');
    expect(fold('\ufee9')).toBe('\u0647');
  });
});

describe('what does not tell words apart', () => {
  it('finds a Greek word that ends in sigma, in capitals or not', () => {
    expect(fold('ΟΔΟΣ')).toBe(fold('οδός'));
    const index = indexPage([item('Η ΟΔΟΣ ΣΟΦΟΚΛΕΟΥΣ', 0, 0)]);
    expect(findIn(index, fold('οδός'))).toHaveLength(1);
    expect(findIn(index, fold('Σοφοκλέους'))).toHaveLength(1);
    expect(findIn(indexPage([item('η οδός', 0, 0)]), fold('ΟΔΟΣ'))).toHaveLength(1);
  });

  it('reads past the tatweel that stretches an Arabic word, and the soft hyphen', () => {
    expect(fold('عـــربي')).toBe('عربي');
    expect(findIn(indexPage([item('نص عـــربي', 0, 0)]), fold('عربي'))).toHaveLength(1);
    expect(fold('co\u00adoperate')).toBe('cooperate');
  });

  it('finds a word hyphenated across a line end as one word', () => {
    const index = indexPage([
      item('an exam-', 0, 0, { endOfLine: true }),
      item('ple of it', 0, 14),
    ]);
    const [hit, ...more] = findIn(index, 'example');
    expect(more).toEqual([]);
    // Both halves are marked; the hyphen is not part of the match.
    expect(hitParts(index, hit!)).toEqual([
      { item: 0, from: 3, to: 7 },
      { item: 1, from: 0, to: 3 },
    ]);
  });

  it('finds a word whose own hyphen ends the line with the hyphen, and without it', () => {
    const index = indexPage([
      item('a well-', 0, 0, { endOfLine: true }),
      item('known one, well-known', 0, 14),
    ]);
    const halves = [
      { item: 0, from: 2, to: 6 },
      { item: 1, from: 0, to: 5 },
    ];
    expect(findIn(index, 'wellknown').map((hit) => hitParts(index, hit))).toEqual([halves]);
    // As it is written too: there, and where it stands on one line.
    expect(findIn(index, 'well-known').map((hit) => hitParts(index, hit))).toEqual([
      halves,
      [{ item: 1, from: 11, to: 21 }],
    ]);
    expect(findIn(index, 'a well-known one')).toHaveLength(1);

    // A word the line broke is found the same two ways, and not as two words.
    const broken = indexPage([item('exam-', 0, 0, { endOfLine: true }), item('ple', 0, 14)]);
    expect(findIn(broken, 'example')).toHaveLength(1);
    expect(findIn(broken, 'exam-ple')).toHaveLength(1);
    expect(findIn(broken, 'exam ple')).toEqual([]);
  });

  it('keeps a hyphen that is not a line break, or is not inside a word', () => {
    // On one line.
    expect(indexPage([item('well-', 0, 0), item('known', 30, 0)]).text).toBe('well-known');
    // Before a capital: a range or a name, not a broken word.
    expect(indexPage([item('Anglo-', 0, 0, { endOfLine: true }), item('Saxon', 0, 14)]).text).toBe(
      'anglo- saxon',
    );
    // A dash on its own.
    expect(indexPage([item('this -', 0, 0, { endOfLine: true }), item('that', 0, 14)]).text).toBe(
      'this - that',
    );
  });
});

describe('right-to-left lines, their items in reading order', () => {
  const rtl = (text: string, x: number, width: number, more: Partial<TextItem> = {}) =>
    item(text, x, 0, { width, dir: 'rtl', ...more });

  // "الطقس جميل اليوم في القاهرة": one item a word, the first of them the rightmost.
  const arabic = [
    rtl('الطقس', 170, 30),
    rtl('جميل', 140, 24),
    rtl('اليوم', 104, 30),
    rtl('في', 86, 12),
    rtl('القا\u06beرة', 44, 36),
  ];

  it('finds Arabic words across items, whichever heh the font gave', () => {
    const index = indexPage(arabic);
    expect(index.text).toBe(fold('الطقس جميل اليوم في القاهرة'));
    expect(findIn(index, fold('في القاهرة'))).toHaveLength(1);
    expect(findIn(index, fold('جميل اليوم'))).toEqual([{ start: 6, end: 16 }]);
  });

  it('finds a word that arrives a letter at a time', () => {
    // No gap between the letters, a wide one before the next word.
    const letters = [...'عربي'].map((letter, i) => rtl(letter, 100 - 6 * (i + 1), 6));
    const index = indexPage([...letters, rtl('نص', 58, 12)]);
    expect(index.text).toBe('عربي نص');
    expect(hitParts(index, findIn(index, fold('ربي ن'))[0]!)).toEqual([
      { item: 1, from: 0, to: 1 },
      { item: 2, from: 0, to: 1 },
      { item: 3, from: 0, to: 1 },
      { item: 4, from: 0, to: 1 },
    ]);
  });

  it('finds Hebrew words across items', () => {
    const index = indexPage([rtl('מזג', 150, 18), rtl('האוויר', 108, 36), rtl('נעים', 78, 24)]);
    expect(index.text).toBe('מזג האוויר נעים');
    expect(hitParts(index, findIn(index, 'מזג האוויר')[0]!)).toEqual([
      { item: 0, from: 0, to: 3 },
      { item: 1, from: 0, to: 6 },
    ]);
  });

  it('marks a match over several items with a box on each, not one from end to end', () => {
    const index = indexPage(arabic);
    // The last two letters of one word, a whole word, the first two of the next.
    const parts = hitParts(index, findIn(index, fold('يل اليوم في'))[0]!);
    expect(parts).toEqual([
      { item: 1, from: 2, to: 4 },
      { item: 2, from: 0, to: 5 },
      { item: 3, from: 0, to: 2 },
    ]);
    const boxes = parts.map((part) => partBox(arabic[part.item]!, part.from, part.to));
    expect(boxes.map(({ x, width }) => [x, width])).toEqual([
      // The end of a right-to-left word is its left half.
      [140, 12],
      [104, 30],
      [86, 12],
    ]);
    // Each box stays inside its own item, and the gaps between words are left clear.
    boxes.forEach((box, i) => {
      const of = arabic[parts[i]!.item]!;
      expect(box.x).toBeGreaterThanOrEqual(of.x);
      expect(box.x + box.width).toBeLessThanOrEqual(of.x + of.width);
    });
  });

  it('starts a part of a right-to-left item at its right end', () => {
    const index = indexPage(arabic);
    const [part] = hitParts(index, findIn(index, fold('الط'))[0]!);
    expect(partBox(arabic[0]!, part!.from, part!.to)).toMatchObject({ x: 182, width: 18 });
  });
});

describe('indexPage and findIn', () => {
  it('finds words that run across items and lines', () => {
    const index = indexPage([
      item('The quick br', 0, 0),
      item('own fox', 72, 0, { endOfLine: true }),
      item('jumps over', 0, 14),
    ]);
    expect(index.text).toBe('the quick brown fox jumps over');
    const [hit] = findIn(index, fold('Brown Fox Jumps'));
    expect(hit).toEqual({ start: 10, end: 25 });
    expect(hitParts(index, hit!)).toEqual([
      { item: 0, from: 10, to: 12 },
      { item: 1, from: 0, to: 7 },
      { item: 2, from: 0, to: 5 },
    ]);
  });

  it('puts a space where a gap stands for one, and none inside a word', () => {
    expect(indexPage([item('Hel', 0, 0), item('lo', 18, 0), item('you', 60, 0)]).text).toBe(
      'hello you',
    );
  });

  it('leads a match in folded text back to the characters as written', () => {
    const index = indexPage([item('Zürich ﬁrst', 0, 0)]);
    const [hit] = findIn(index, fold('FIRST'));
    // The ligature is one character in the file and two in the match.
    expect(hitParts(index, hit!)).toEqual([{ item: 0, from: 7, to: 11 }]);
    expect(hitParts(index, findIn(index, 'zurich')[0]!)).toEqual([{ item: 0, from: 0, to: 6 }]);
  });

  it('finds every place, none overlapping, and nothing for nothing', () => {
    const index = indexPage([item('aaaa banana', 0, 0)]);
    expect(findIn(index, 'aa')).toHaveLength(2);
    expect(findIn(index, 'ana')).toEqual([{ start: 6, end: 9 }]);
    expect(findIn(index, '')).toEqual([]);
    expect(findIn(index, 'zebra')).toEqual([]);
  });
});

describe('stepping through matches', () => {
  const found = flatten([
    [{ start: 0, end: 1 }],
    undefined,
    [],
    [
      { start: 2, end: 3 },
      { start: 5, end: 6 },
    ],
  ]);

  it('lists matches in reading order', () => {
    expect(found).toEqual([
      { page: 0, hit: 0 },
      { page: 3, hit: 0 },
      { page: 3, hit: 1 },
    ]);
  });

  it('goes round at both ends', () => {
    expect(step(2, 3, 1)).toBe(0);
    expect(step(0, 3, -1)).toBe(2);
    expect(step(-1, 3, 1)).toBe(0);
    expect(step(0, 0, 1)).toBe(-1);
  });

  it('starts from the page in view, or from the top when nothing follows', () => {
    expect(firstFrom(found, 1)).toBe(1);
    expect(firstFrom(found, 0)).toBe(0);
    expect(firstFrom(found, 4)).toBe(0);
    expect(firstFrom([], 2)).toBe(-1);
  });
});

describe('runFind', () => {
  const pages = ['alpha beta', 'beta', 'gamma', 'beta beta'];
  const textOf = (page: number) => Promise.resolve(pages[page]!);

  it('reads every page once, starting where asked and going round', async () => {
    const seen: [number, number][] = [];
    const done = await runFind(
      4,
      textOf,
      'beta',
      2,
      (page, hits) => seen.push([page, hits.length]),
      new AbortController().signal,
    );
    expect(done).toBe(true);
    expect(seen).toEqual([
      [2, 0],
      [3, 2],
      [0, 1],
      [1, 1],
    ]);
  });

  it('stops when told to, reporting nothing more', async () => {
    const controller = new AbortController();
    const onPage = vi.fn((page: number) => {
      if (page === 1) controller.abort();
    });
    expect(await runFind(4, textOf, 'beta', 0, onPage, controller.signal)).toBe(false);
    expect(onPage).toHaveBeenCalledTimes(2);
  });

  it('pauses when it has held the screen long enough, and can be stopped there', async () => {
    const controller = new AbortController();
    let now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += 10));
    const pause = vi.fn(async () => {
      if (pause.mock.calls.length === 2) controller.abort();
    });
    const onPage = vi.fn();
    expect(await runFind(4, textOf, 'beta', 0, onPage, controller.signal, pause)).toBe(false);
    expect(pause).toHaveBeenCalledTimes(2);
    expect(onPage).toHaveBeenCalledTimes(2);
    clock.mockRestore();
  });

  it('goes on past a page that cannot be read', async () => {
    const seen: number[] = [];
    const broken = (page: number) => (page === 1 ? Promise.reject(new Error('no')) : textOf(page));
    await runFind(
      4,
      broken,
      'beta',
      0,
      (_, hits) => seen.push(hits.length),
      new AbortController().signal,
    );
    expect(seen).toEqual([1, 0, 0, 2]);
  });
});
