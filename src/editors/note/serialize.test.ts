// @vitest-environment jsdom
import { getSchema, type JSONContent } from '@tiptap/core';
import { Fragment, type Node } from '@tiptap/pm/model';
import { EditorState, type Transaction } from '@tiptap/pm/state';
import { canJoin, canSplit } from '@tiptap/pm/transform';
import { describe, expect, it } from 'vitest';
import { noteExtensions } from './extensions';
import { serializeMarkdown } from './markdown';
import { readDocument } from './read';
import { writeDocument } from './write';

const DOCS = 150;
const EDITS = 12;
const BRACKET_TEXTS = 600;

const schema = getSchema(noteExtensions);

// Seeded, so a failure repeats.
let seed = 1;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const below = (n: number) => Math.floor(random() * n);
const pick = <T>(list: readonly T[]) => list[below(list.length)]!;
const chance = (p: number) => random() < p;
const times = <T>(n: number, make: () => T) => Array.from({ length: n }, make);

const WORDS = [
  ...['word', 'two words', 'a_b', 'R&D', '<x>', '&amp;', '&nbsp;', '# x', '- y', '1. z', '> q'],
  ...['---', '===', '[1]', '[x]', 'a[i]', '[a](b)', '!', '`', '*', '~', '|', '  ', '\u00a0', '\\'],
];

const node = (type: string, content?: JSONContent[], attrs?: object): JSONContent => ({
  type,
  ...(attrs && { attrs }),
  ...(content?.length && { content }),
});
const words = () => times(1 + below(3), () => pick(WORDS)).join(' ');

function inline(): JSONContent[] {
  return times(1 + below(3), () => {
    if (chance(0.08)) return node('hardBreak');
    if (chance(0.06)) return node('image', undefined, { src: 'a.png', alt: pick(WORDS) });
    const marks = ['bold', 'italic', 'strike', 'code'].filter(() => chance(0.12));
    const link = chance(0.1) ? [{ type: 'link', attrs: { href: 'https://a.io/b_c' } }] : [];
    return { type: 'text', text: words(), marks: [...marks.map((type) => ({ type })), ...link] };
  });
}

const paragraph = () => node('paragraph', chance(0.15) ? [] : inline());

function list(depth: number): JSONContent {
  const type = pick(['bulletList', 'orderedList', 'taskList']);
  const items = times(1 + below(3), () => {
    // Deep, with other blocks inside items, as each item is remembered on its own.
    const inside = () => pick([() => list(depth + 1), () => list(depth + 1), code, table])();
    const nested = depth < 4 && chance(depth < 2 ? 0.3 : 0.2) ? [inside()] : [];
    return type === 'taskList'
      ? node('taskItem', [paragraph(), ...nested], { checked: chance(0.5) })
      : node('listItem', [paragraph(), ...nested]);
  });
  return node(type, items, type === 'orderedList' && chance(0.3) ? { start: 4 } : undefined);
}

function table(): JSONContent {
  const columns = 1 + below(3);
  const row = (cell: string) =>
    node(
      'tableRow',
      times(columns, () => node(cell, [paragraph()])),
    );
  return node('table', [row('tableHeader'), ...times(below(3), () => row('tableCell'))]);
}

const code = () => {
  const text = pick(['x = 1', '```\nfenced\n```', '- [ ] not a task\n\n', 'a < b & [c]', '']);
  return node('codeBlock', text ? [{ type: 'text', text }] : [], { language: pick(['', 'ts']) });
};

const BLOCKS: (() => JSONContent)[] = [
  paragraph,
  paragraph,
  () => node('heading', chance(0.1) ? [] : inline(), { level: 1 + below(3) }),
  () => list(0),
  () => list(0),
  () =>
    node(
      'blockquote',
      times(1 + below(2), () => (chance(0.7) ? paragraph() : list(1))),
    ),
  code,
  table,
  () => node('horizontalRule'),
];
const block = () => schema.nodeFromJSON(pick(BLOCKS)());

/** Start and end of every top-level block. */
function spans(doc: Node) {
  const found: { from: number; to: number; node: Node }[] = [];
  doc.forEach((child, from) => found.push({ from, to: from + child.nodeSize, node: child }));
  return found;
}

/** A position inside some text block, however deep. */
function cursor(doc: Node) {
  const found: { from: number; size: number }[] = [];
  doc.descendants((child, pos) => {
    if (child.isTextblock) found.push({ from: pos + 1, size: child.content.size });
  });
  const at = found.length ? pick(found) : undefined;
  return at && { pos: at.from + below(at.size + 1), end: at.from + at.size };
}

function otherList(list: Node): Node {
  const type = pick(['bulletList', 'orderedList', 'taskList']);
  const item = schema.nodes[type === 'taskList' ? 'taskItem' : 'listItem']!;
  const items = list.children.map((child) => item.create(null, child.content));
  return schema.nodes[type]!.create(null, items);
}

const EDITS_BY_KIND: ((state: EditorState) => Transaction | null)[] = [
  ({ doc, tr }) => tr.insert(pick([0, ...spans(doc).map((span) => span.to)]), block()),
  ({ doc, tr }) => {
    const { from, to } = pick(spans(doc));
    return tr.delete(from, to);
  },
  ({ doc, tr }) => {
    const { from, to } = pick(spans(doc));
    return tr.replaceWith(from, to, block());
  },
  // The same node object in two places.
  ({ doc, tr }) => tr.insert(pick(spans(doc)).from, Fragment.from(pick(spans(doc)).node)),
  ({ doc, tr }) => {
    const at = cursor(doc);
    return at ? tr.insertText(pick(WORDS), at.pos) : null;
  },
  ({ doc, tr }) => {
    const at = cursor(doc);
    return at && at.pos < at.end ? tr.delete(at.pos, at.pos + 1) : null;
  },
  ({ doc, tr }) => {
    const at = cursor(doc);
    return at && canSplit(doc, at.pos) ? tr.split(at.pos) : null;
  },
  // A new list item, or the two halves of one.
  ({ doc, tr }) => {
    const at = cursor(doc);
    return at && canSplit(doc, at.pos, 2) ? tr.split(at.pos, 2) : null;
  },
  // The same item object under another list, number or depth.
  ({ doc, tr }) => {
    const items: { pos: number; node: Node }[] = [];
    doc.descendants((child, pos) => {
      if (child.type.name === 'listItem') items.push({ pos, node: child });
    });
    return items.length ? tr.insert(pick(items).pos, pick(items).node) : null;
  },
  ({ doc, tr }) => {
    const { from } = pick(spans(doc));
    return from > 0 && canJoin(doc, from) ? tr.join(from) : null;
  },
  ({ doc, tr }) => {
    const lists = spans(doc).filter(({ node }) => node.type.name.endsWith('List'));
    if (!lists.length) return null;
    const { from, to, node } = pick(lists);
    return tr.replaceWith(from, to, otherList(node));
  },
  ({ doc, tr }) => {
    const at = cursor(doc);
    const mark = schema.marks[pick(['bold', 'italic', 'code'])]!.create();
    return at ? tr.addMark(at.pos, at.end, mark) : null;
  },
  ({ doc, tr }) => {
    const [a, b] = [below(doc.content.size + 1), below(doc.content.size + 1)];
    return tr.delete(Math.min(a, b), Math.max(a, b));
  },
];

const full = (doc: Node) => serializeMarkdown(doc.toJSON() as JSONContent);

describe('writeDocument', () => {
  it.each([
    [[node('paragraph')]],
    [[node('paragraph', [{ type: 'text', text: '  ' }]), node('paragraph')]],
    [[node('paragraph', [{ type: 'text', text: '\u00a0' }])]],
    [[node('paragraph'), node('paragraph', [{ type: 'text', text: 'x' }]), node('paragraph')]],
    [[list(2), list(2), code(), table(), paragraph()]],
  ])('matches the full serializer on edge document %#', (content) => {
    const doc = schema.nodeFromJSON(node('doc', content));
    expect(writeDocument(doc)).toBe(full(doc));
  });

  it('matches the full serializer after every random edit', () => {
    seed = 20260101;
    let compared = 0;
    for (let i = 0; i < DOCS; i++) {
      const doc = schema.topNodeType.create(null, times(1 + below(6), block));
      let state = EditorState.create({ doc });
      expect(writeDocument(state.doc)).toBe(full(state.doc));
      for (let step = 0; step < EDITS; step++) {
        let next: Transaction | null = null;
        try {
          next = pick(EDITS_BY_KIND)(state);
        } catch {
          // Not every random position allows every edit.
        }
        if (!next?.docChanged) continue;
        state = state.apply(next);
        expect(writeDocument(state.doc)).toBe(full(state.doc));
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(DOCS * EDITS * 0.7);
  });
});

describe('brackets', () => {
  const PIECES = [
    ...['[', '[', ']', ']', '(', ')', ':', 'x', 'X', '1', 'a', ' ', ' ', '!', '^', '-', '+', '#'],
    ...['.', '>', '\\', '*', '`', '|', '[x]', '[1]', '[ ]', '[]', '[^1]', ']('],
  ];
  const text = (value: string): JSONContent => ({ type: 'text', text: value });
  const CONTAINERS: ((content: JSONContent[]) => JSONContent)[] = [
    (content) => node('paragraph', content),
    (content) => node('heading', content, { level: 2 }),
    (content) => node('bulletList', [node('listItem', [node('paragraph', content)])]),
    (content) => node('taskList', [node('taskItem', [node('paragraph', content)])]),
    (content) => node('blockquote', [node('paragraph', content)]),
    (content) =>
      node('table', [node('tableRow', [node('tableHeader', [node('paragraph', content)])])]),
  ];

  it.each([
    ['a [1] b', 'a [1] b'],
    ['see a[i] here', 'see a[i] here'],
    ['mid [x] line', 'mid [x] line'],
    ['[1] first', '[1] first'],
    // Only what could open a link, an image or a box is escaped.
    ['[x] first', '\\[x] first'],
    ['[a](b)', '\\[a](b)'],
    ['[a]: b', '\\[a]: b'],
    ['[a][b]', '\\[a]\\[b]'],
    ['[[w]]', '\\[\\[w]]'],
    ['[^1] [!NOTE]', '\\[^1] \\[!NOTE]'],
    ['a) first', 'a) first'],
    ['iv. then', 'iv. then'],
    ['Mr. Smith', 'Mr. Smith'],
    ['a - [ ] b', 'a - [ ] b'],
  ])('writes %s as %s', (typed, stored) => {
    const paragraph = node('paragraph', [text(typed)]);
    expect(serializeMarkdown(node('doc', [paragraph]))).toBe(stored);
    expect(readDocument(stored).content).toEqual([paragraph]);
  });

  it('reads any bracket text back as it was typed', () => {
    seed = 7;
    for (let i = 0; i < BRACKET_TEXTS; i++) {
      // Outer and repeated spaces are not kept by Markdown, brackets or not.
      const typed = times(1 + below(10), () => pick(PIECES))
        .join('')
        .replace(/ +/g, ' ')
        .trim();
      if (!typed) continue;
      // Sometimes the text after a space is bold, so brackets sit beside a mark.
      const split = chance(0.3) ? typed.indexOf(' ') + 1 : 0;
      const content = split
        ? [text(typed.slice(0, split)), { ...text(typed.slice(split)), marks: [{ type: 'bold' }] }]
        : [text(typed)];
      const doc = schema.nodeFromJSON(node('doc', [pick(CONTAINERS)(content)]));
      const markdown = serializeMarkdown(doc.toJSON() as JSONContent);
      const back = schema.nodeFromJSON(readDocument(markdown));
      expect(back.toJSON(), `${JSON.stringify(typed)} -> ${JSON.stringify(markdown)}`).toEqual(
        doc.toJSON(),
      );
    }
  });
});

describe('code block info', () => {
  it.each(['a\\*b', '&amp;', '`x', '~y'])('keeps %j', (language) => {
    const block = node('codeBlock', [{ type: 'text', text: 'z' }], { language });
    const stored = serializeMarkdown(node('doc', [block]));
    expect(readDocument(stored).content).toEqual([block]);
  });
});

describe('lines in a list', () => {
  it('indents a code line that begins with a separator', () => {
    const code = {
      type: 'codeBlock',
      attrs: { language: null },
      content: [{ type: 'text', text: 'a\n\u2028b' }],
    };
    const item = node('listItem', [node('paragraph', [{ type: 'text', text: 'x' }]), code]);
    const stored = serializeMarkdown(node('doc', [node('bulletList', [item])]));
    expect(readDocument(stored).content?.[0]?.content?.[0]?.content?.[1]).toEqual(code);
  });
});
