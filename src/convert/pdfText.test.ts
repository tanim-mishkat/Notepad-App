// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { LineBlock } from './lineLayout';
import mdToPdf from './mdToPdf';

// What reaches pdfmake, as text nodes or as drawn blocks.
const seen = vi.hoisted(() => ({ content: [] as unknown[], drawn: [] as string[] }));
vi.mock('./pdfEngine', () => ({
  createPdfBlob: vi.fn(async (definition: { content: unknown[] }) => {
    seen.content = definition.content;
    return new Blob([], { type: 'application/pdf' });
  }),
}));
vi.mock('./lineRender', () => ({
  createLineDrawer: async () => (block: LineBlock) => {
    seen.drawn.push(block.text);
    return [];
  },
}));

const texts = (value: unknown): string[] => {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(texts);
  if (!value || typeof value !== 'object') return [];
  const node = value as Record<string, unknown>;
  return ['text', 'stack', 'columns', 'table', 'body'].flatMap((key) => texts(node[key]));
};

async function reaching(markdown: string): Promise<string> {
  seen.content = [];
  seen.drawn = [];
  await mdToPdf(new Blob([markdown]), 'n');
  return [...texts(seen.content), ...seen.drawn].join(' ');
}

const AWKWARD = ['&#9;', '&#1;', '&#xd800;', '&#0;', '&#13;', '&#x85;', '&#xffff;', '\t', '\u0001'];
const BLOCKS = {
  paragraph: (text: string) => text,
  heading: (text: string) => `## ${text}`,
  cell: (text: string) => `| a |\n|---|\n| ${text} |`,
  item: (text: string) => `- ${text}`,
  quote: (text: string) => `> ${text}`,
  code: (text: string) => '```\n' + text + '\n```',
};

describe('text reaching the PDF', () => {
  it.each(Object.entries(BLOCKS))('never loses a %s', async (_, block) => {
    for (const awkward of AWKWARD) {
      const markdown = `before\n\n${block(`Price${awkward}40 euros`)}\n\nafter`;
      const out = await reaching(markdown);
      for (const word of ['before', 'Price', '40 euros', 'after']) expect(out).toContain(word);
    }
  });

  it('keeps the rest of a note beside drawn blocks', async () => {
    const out = await reaching('one\n\nবাংলা\n\ntwo\t🎉');
    for (const word of ['one', 'বাংলা', 'two    🎉']) expect(out).toContain(word);
  });

  it('composes accents before asking the font', async () => {
    expect(await reaching('Cafe\u0301')).toBe('Café');
    expect(seen.drawn).toEqual([]);
  });
});
