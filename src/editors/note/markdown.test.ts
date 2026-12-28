// @vitest-environment jsdom
import { generateHTML, getSchema, type JSONContent } from '@tiptap/core';
import { describe, expect, it } from 'vitest';
import { noteExtensions } from './extensions';
import { htmlToMarkdown, isLossless, serializeMarkdown } from './markdown';
import { readDocument } from './read';
import { toLinkHref } from './links';

const normalizeMarkdown = (markdown: string) => serializeMarkdown(readDocument(markdown));
const markdownToHtml = (markdown: string) => generateHTML(readDocument(markdown), noteExtensions);

const FIXTURE = `# Title

## Section

### Detail

A paragraph with **bold**, *italic*, ~~struck~~, \`inline <code> & more\` and a [link](https://example.com/a?b=1&c=2).
A second line with a bare https://example.com/x_y address.

- bullet one
- bullet two
  - nested bullet

1. first
2. second

- [ ] open task
- [x] done task
  - [ ] nested task

> A quote with **weight** and [\`code link\`](https://example.com).

\`\`\`ts
const a = 1 < 2 && "b"; // **not bold**
\`\`\`

| Name | Value |
| ---- | ----- |
| one  | 1     |

---

![a chart](chart.png "Q3")

R&D costs < 5 -> fine, snake_case stays.`;

const WORDS = [
  'Title',
  'Section',
  'Detail',
  'inline <code> & more',
  'https://example.com/x_y',
  'nested bullet',
  'second',
  'nested task',
  'code link',
  '**not bold**',
  'Value',
  '![a chart](chart.png "Q3")',
  'R&D costs < 5 -> fine, snake_case stays.',
];

describe('Markdown round trip', () => {
  const once = normalizeMarkdown(FIXTURE);

  it('is stable after one pass', () => {
    expect(normalizeMarkdown(once)).toBe(once);
  });

  it('keeps the visible text and writes the expected style', () => {
    for (const word of WORDS) expect(once).toContain(word);
    expect(once).toContain('- [x] done task');
    expect(once).toContain('**bold**, *italic*, ~~struck~~');
    expect(once).toContain('```ts\n');
    expect(once).not.toMatch(/&amp;|&lt;|&gt;|&nbsp;|\uE000|\uE001|\uE002|\uE003/);
  });

  it('reads the fixture as lossless', () => {
    expect(isLossless(FIXTURE)).toBe(true);
    expect(isLossless('')).toBe(true);
  });

  it.each([
    '# x',
    '- x',
    '+ x',
    '1. x',
    '2) x',
    '> x',
    '---',
    '===',
    '<b>x</b>',
    '&amp; &copy;',
    '*x* _y_ `z` [a](b)',
  ])('keeps literal text %s as a paragraph', (text) => {
    const paragraph = { type: 'paragraph', content: [{ type: 'text', text }] };
    const markdown = serializeMarkdown({ type: 'doc', content: [paragraph] });
    expect(readDocument(markdown).content).toEqual([paragraph]);
  });

  it('keeps blank lines and backticks inside code blocks', () => {
    for (const source of ['```\none\n\n\n\n\n\ntwo\n```', '````\n```\nx\n```\n````']) {
      expect(normalizeMarkdown(source)).toBe(source);
    }
  });

  // Task lists are cut out before parsing, so their edges need a check of their own.
  it('reads a task list written directly under a paragraph', () => {
    const blocks = readDocument('text\n- [ ] task').content!.map((block) => block.type);
    expect(blocks).toEqual(['paragraph', 'taskList']);
  });

  it('ends a task list where the next unindented block starts', () => {
    const source =
      '- [ ] a\n  - [x] nested\n\n  ```\n  code\n  ```\n\ntext\n\n- [ ] b\n\n# Heading\n\n- plain';
    const types = readDocument(source).content?.map((node) => node.type);
    expect(types).toEqual(['taskList', 'paragraph', 'taskList', 'heading', 'bulletList']);
    expect(normalizeMarkdown(normalizeMarkdown(source))).toBe(normalizeMarkdown(source));
  });

  it.each([
    ['front matter', '---\ntitle: x\n---\n\nbody'],
    ['footnotes', 'text[^1]\n\n[^1]: note'],
    ['raw HTML', '<div class="x">text</div>'],
    ['HTML comments', 'a <!-- hidden --> b'],
    ['unknown tags', '<custom>x</custom>'],
    ['maths', '$a_1 + b_2$'],
    ['link definitions', '[//]: # (hidden)\n\ntext'],
    ['wiki links', 'see [[Other note]]'],
    ['callouts', '> [!NOTE]\n> text'],
  ])('flags %s as unsupported', (_, source) => {
    expect(isLossless(source)).toBe(false);
  });
});

describe('htmlToMarkdown', () => {
  it('reads Word-style HTML', () => {
    const markdown = htmlToMarkdown(`<html><head><style>p{}</style></head><body>
      <h1 class="MsoTitle">Report<o:p></o:p></h1>
      <p class="MsoNormal"><b>bold</b> <i>italic</i> <a href="https://example.com">link</a></p>
      <ul><li><p>one</p><ul><li>two</li></ul></li></ul>
      <table><tr><th>h1</th><th>h2</th></tr><tr><td><p>c1</p></td><td>c2</td></tr></table>
    </body></html>`);
    expect(markdown).toBe(
      '# Report\n\n**bold** *italic* [link](https://example.com)\n\n- one\n  - two\n\n' +
        '| h1  | h2  |\n| --- | --- |\n| c1  | c2  |',
    );
  });
});

describe('hostile input', () => {
  const HOSTILE = [
    '<script>alert(1)</script>',
    '<img src=x onerror="alert(1)">',
    '<a href="javascript:alert(1)">a</a>',
    '<a href="jav&#x09;ascript:alert(1)">b</a>',
    '<iframe src="https://example.com"><p>fallback</p></iframe>',
    '<img src="javascript:alert(1)">',
    '<svg onload="alert(1)"></svg>',
  ].join('\n\n');

  const unsafe = (html: string) => {
    const { body } = new DOMParser().parseFromString(html, 'text/html');
    const elements = [...body.querySelectorAll('*')];
    return elements.filter(
      (element) =>
        /^(script|iframe|svg|object|embed)$/i.test(element.tagName) ||
        [...element.attributes].some(
          ({ name, value }) => name.startsWith('on') || /script:/i.test(value.replace(/\s/g, '')),
        ),
    );
  };

  it('leaves nothing executable in either direction', () => {
    const markdown = htmlToMarkdown(HOSTILE);
    expect(markdown).not.toMatch(/javascript:|onerror|<script|<iframe|onload/i);
    expect(unsafe(markdownToHtml(markdown))).toEqual([]);
    expect(unsafe(markdownToHtml(HOSTILE))).toEqual([]);
    expect(unsafe(markdownToHtml('[x](javascript:alert(1)) ![y](javascript:alert(2))'))).toEqual(
      [],
    );
  });

  it('allows only web and mail links', () => {
    expect(toLinkHref('example.com/a')).toBe('https://example.com/a');
    expect(toLinkHref(' http://example.com ')).toBe('http://example.com');
    expect(toLinkHref('me@example.com')).toBe('mailto:me@example.com');
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'file:///c', 'two words', 'x']) {
      expect(toLinkHref(bad)).toBeNull();
    }
  });
});

describe('emphasis next to punctuation', () => {
  it.each([
    ['<b>Total:</b>500', '**Total**:500'],
    ['<b>Total: </b>500', '**Total:** 500'],
    ['<b>Total:</b> 500', '**Total:** 500'],
    ['a<b>(x)</b>', 'a(**x)**'],
    ['<i>Total:</i>500', '*Total*:500'],
    ['<s>Total:</s>500', '~~Total~~:500'],
    ['<b>テスト。</b>テスト', '**テスト**。テスト'],
    ['<b>🙂</b>a', '🙂a'],
  ])('writes %s as %s', (html, markdown) => {
    expect(htmlToMarkdown(`<p>${html}</p>`)).toBe(markdown);
  });

  it('never shows a delimiter as text, wherever the marks fall', () => {
    let seed = 11;
    const below = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const PIECES = [
      ...['a', 'b', '5', 'テ', '。', '🙂', '👨‍👩‍👧', 'é', ' ', ' ', '.', ':', '(', ')', '"'],
      ...['!', '-', '[', ']', '#', '+', '>', '|', '&', '<'],
    ];
    const block = (content: JSONContent[]) => ({ type: 'paragraph', content });
    const CONTAINERS: ((content: JSONContent[]) => JSONContent)[] = [
      block,
      (content) => ({ type: 'heading', attrs: { level: 2 }, content }),
      (content) => ({
        type: 'bulletList',
        content: [{ type: 'listItem', content: [block(content)] }],
      }),
    ];

    for (let i = 0; i < 400; i++) {
      const typed = Array.from({ length: 1 + below(10) }, () => PIECES[below(PIECES.length)]!);
      // A blank block has no text to mark.
      if (!typed.join('').trim()) continue;
      // Code and a link that cross each other are a separate limit of the serializer.
      const wrapper = below(2) ? 'code' : 'link';
      const ranges = ['bold', 'italic', 'strike', wrapper].map((type) => {
        const from = below(typed.length);
        const to =
          below(8) < (type === 'code' || type === 'link' ? 1 : 4) ? from + 1 + below(5) : from;
        const attrs = type === 'link' ? { attrs: { href: 'https://a.io' } } : {};
        return { mark: { type, ...attrs }, from, to };
      });
      const content = typed.map((text, at) => ({
        type: 'text',
        text,
        marks: ranges.filter(({ from, to }) => at >= from && at < to).map(({ mark }) => mark),
      }));
      // Through the schema, which joins neighbours and orders marks as the editor does.
      const doc = getSchema(noteExtensions)
        .nodeFromJSON({ type: 'doc', content: [CONTAINERS[below(CONTAINERS.length)]!(content)] })
        .toJSON() as JSONContent;

      const markdown = serializeMarkdown(doc);
      const shown = document.createElement('div');
      shown.innerHTML = markdownToHtml(markdown);
      expect(shown.textContent.replace(/\s/g, ''), JSON.stringify(markdown)).toBe(
        typed.join('').replace(/\s/g, ''),
      );
    }
  });
});

describe('thousands of unclosed asterisks', () => {
  // Matching them up takes quadratic time, so they are read as the characters they are.
  it('are read as typed, in source mode', () => {
    const text = '*a '.repeat(30_000).trim();
    expect(isLossless(text)).toBe(false);
    const [paragraph] = readDocument(text).content!;
    expect(paragraph!.content).toEqual([{ type: 'text', text }]);
  });
});
