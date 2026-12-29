import { afterEach, describe, expect, it } from 'vitest';
import type { TextItem } from './engine';
import { joinRuns, layerItems, partBox, selectedText, separator, spanBox } from './textLayer';

const item = (more: Partial<TextItem> = {}): TextItem => ({
  text: 'Hello',
  x: 100,
  y: 200,
  width: 50,
  height: 10,
  angle: 0,
  dir: 'ltr',
  endOfLine: false,
  ...more,
});

describe('spanBox', () => {
  it('puts the span at the run, in the size and width the page gives it', () => {
    // The browser would set this text 2.5 times its font size wide; the page says 5 times.
    expect(spanBox(item(), 2, 2.5)).toEqual({
      left: 200,
      top: 400,
      fontSize: 20,
      transform: 'scaleX(2)',
    });
  });

  it('turns a rotated run about its corner', () => {
    expect(spanBox(item({ angle: 90 }), 1, 5).transform).toBe('rotate(90deg) scaleX(1)');
  });

  it('leaves the width alone when there is nothing to measure it by', () => {
    expect(spanBox(item(), 1, 0).transform).toBe('scaleX(1)');
    expect(spanBox(item({ width: 0 }), 1, 3).transform).toBe('scaleX(1)');
  });
});

describe('partBox', () => {
  it('is the stretch of the run its characters take', () => {
    // Without a measure, every character is a fifth of the run.
    expect(partBox(item(), 1, 3)).toEqual({ x: 110, y: 200, width: 20, height: 10, angle: 0 });
    expect(partBox(item(), 0, 5)).toMatchObject({ x: 100, width: 50 });
  });

  it('uses real widths when it can measure', () => {
    const measure = (text: string) => [...text].reduce((w, c) => w + (c === 'l' ? 1 : 3), 0);
    // H3 e3 l1 l1 o3 = 11: "ll" starts at 6/11 and is 2/11 wide.
    const box = partBox(item({ width: 110 }), 2, 4, measure);
    expect(box.x).toBeCloseTo(160);
    expect(box.width).toBeCloseTo(20);
  });

  it('counts from the right end of a right-to-left run', () => {
    expect(partBox(item({ dir: 'rtl' }), 0, 1)).toMatchObject({ x: 140, width: 10 });
  });

  it('follows the baseline of a turned run', () => {
    const box = partBox(item({ angle: 90 }), 1, 3);
    expect(box.x).toBeCloseTo(100);
    expect(box.y).toBeCloseTo(210);
    expect(box).toMatchObject({ width: 20, angle: 90 });
    const upside = partBox(item({ angle: 180 }), 1, 3);
    expect(upside.x).toBeCloseTo(90);
    expect(upside.y).toBeCloseTo(200);
  });
});

describe('separator and joinRuns', () => {
  const a = item({ text: 'Hello', x: 0, y: 0, width: 30 });

  it('reads a gap as a space, touching runs as one word, another line as a new line', () => {
    expect(separator(a, item({ x: 30.5, y: 0 }))).toBe('');
    expect(separator(a, item({ x: 36, y: 0 }))).toBe(' ');
    expect(separator(a, item({ x: 0, y: 14 }))).toBe('\n');
    expect(separator({ ...a, endOfLine: true }, item({ x: 36, y: 0 }))).toBe('\n');
    expect(separator({ ...a, text: 'Hello ' }, item({ x: 40, y: 0 }))).toBe('');
  });

  it('measures the gap along the baseline of turned text', () => {
    const up = item({ text: 'Hello', x: 50, y: 0, width: 30, angle: 90 });
    expect(separator(up, item({ x: 50, y: 30.5, angle: 90 }))).toBe('');
    expect(separator(up, item({ x: 50, y: 40, angle: 90 }))).toBe(' ');
    expect(separator(up, item({ x: 36, y: 0, angle: 90 }))).toBe('\n');
  });

  it('measures the gap leftwards in right-to-left text', () => {
    const first = item({ text: 'שלום', x: 100, y: 0, width: 30, dir: 'rtl' });
    expect(separator(first, item({ text: 'עולם', x: 64, y: 0, width: 30, dir: 'rtl' }))).toBe(' ');
    expect(separator(first, item({ text: 'ם', x: 70, y: 0, width: 30, dir: 'rtl' }))).toBe('');
  });

  it('joins what was selected as it reads', () => {
    expect(
      joinRuns([
        { item: a, text: 'llo' },
        { item: item({ text: 'there', x: 36, y: 0, endOfLine: true }), text: 'there' },
        { item: item({ text: 'again', x: 0, y: 14 }), text: 'ag' },
      ]),
    ).toBe('llo there\nag');
  });
});

describe('selectedText', () => {
  /** A text layer as the page draws it: a span a run, in the order the runs came. */
  function layerOf(items: TextItem[]) {
    const root = document.createElement('div');
    const layer = root.appendChild(document.createElement('div'));
    layer.className = 'pdf-text';
    items.forEach((of, i) => {
      const span = layer.appendChild(document.createElement('span'));
      span.dataset.i = String(i);
      span.textContent = of.text;
    });
    layerItems.set(layer, items);
    document.body.append(root);
    return { root, layer, text: (i: number) => layer.children[i]!.firstChild! };
  }

  function select(from: Node, start: number, to: Node, end: number) {
    const selection = document.getSelection()!;
    selection.setBaseAndExtent(from, start, to, end);
    return selection;
  }

  afterEach(() => {
    document.getSelection()?.removeAllRanges();
    document.body.replaceChildren();
  });

  it('gives what is selected as it reads, from part of one run to part of another', () => {
    const { root, text } = layerOf([
      item({ text: 'Hello', x: 0, y: 0, width: 30 }),
      item({ text: 'there', x: 36, y: 0, width: 30, endOfLine: true }),
      item({ text: 'again', x: 0, y: 14, width: 30 }),
    ]);
    expect(selectedText(root, select(text(0), 2, text(2), 2))).toBe('llo there\nag');
    expect(selectedText(root, select(text(1), 1, text(1), 4))).toBe('her');
    expect(selectedText(root, select(text(1), 1, text(1), 1))).toBe('');
  });

  it('takes nothing of a run the selection only reaches the start of', () => {
    const { root, layer, text } = layerOf([
      item({ text: 'First line', x: 0, y: 0, width: 60, endOfLine: true }),
      item({ text: 'Second line', x: 0, y: 14, width: 66, endOfLine: true }),
      item({ text: 'Third', x: 0, y: 28, width: 30 }),
    ]);
    // A triple click on a line ends at the start of the next, in one of three ways.
    expect(selectedText(root, select(text(0), 0, text(1), 0))).toBe('First line');
    expect(selectedText(root, select(text(0), 0, layer.children[1]!, 0))).toBe('First line');
    expect(selectedText(root, select(text(0), 0, layer, 1))).toBe('First line');
    // And begins at the end of the one before.
    expect(selectedText(root, select(text(0), 10, text(1), 11))).toBe('Second line');
    expect(selectedText(root, select(layer, 1, layer, 2))).toBe('Second line');
    // Everything in the layer.
    expect(selectedText(root, select(layer, 0, layer, 3))).toBe('First line\nSecond line\nThird');
  });

  it('reads a right-to-left line in its own order, the first run the rightmost', () => {
    const rtl = (text: string, x: number, width: number) =>
      item({ text, x, y: 0, width, dir: 'rtl' });
    const { root, text } = layerOf([
      rtl('מזג', 150, 18),
      rtl('האוויר', 108, 36),
      rtl('נעים', 78, 24),
    ]);
    // From inside the first word to inside the last: offsets count letters as they are read.
    expect(selectedText(root, select(text(0), 1, text(2), 2))).toBe('זג האוויר נע');
    expect(selectedText(root, select(text(0), 0, text(1), 6))).toBe('מזג האוויר');
    // Dragged the other way, it is the same text.
    expect(selectedText(root, select(text(2), 2, text(0), 1))).toBe('זג האוויר נע');
  });

  it('joins Arabic that arrives a letter a run into its word', () => {
    const letters = [...'عربي'].map((letter, i) =>
      item({ text: letter, x: 100 - 6 * (i + 1), y: 0, width: 6, dir: 'rtl' }),
    );
    const { root, text } = layerOf([
      ...letters,
      item({ text: 'نص', x: 58, y: 0, width: 12, dir: 'rtl' }),
    ]);
    expect(selectedText(root, select(text(0), 0, text(4), 2))).toBe('عربي نص');
  });
});
