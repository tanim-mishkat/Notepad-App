// @vitest-environment jsdom
import { Editor, type JSONContent } from '@tiptap/core';
import type { Node } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HREFS, WORDS, documents, markdown, randomness } from './arbitrary';
import { noteExtensions } from './extensions';
import { contentOf, htmlToMarkdown, isLossless, serializeMarkdown, whyNot } from './markdown';
import { readDocument } from './read';
import { writeDocument } from './write';
import { pasteMarkdown } from './paste';

// Set higher to search; the committed counts keep the run short.
const RUNS = Number(import.meta.env.VITE_RUNS ?? 1);
const SEED = Number(import.meta.env.VITE_SEED ?? 1);
const EDITED_NOTES = 120 * RUNS;
const FOREIGN_TEXTS = 1500 * RUNS;
const PASTES = 600 * RUNS;
const EXACT_LINES = 600 * RUNS;
const SOURCES = 1500 * RUNS;

const newEditor = () =>
  new Editor({
    element: document.createElement('div'),
    extensions: noteExtensions,
    enablePasteRules: false,
  });

let editor: Editor;
beforeAll(() => {
  // jsdom has no layout; ProseMirror asks for it when it scrolls to the caret.
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
  document.elementFromPoint ??= () => null;
  editor = newEditor();
});
afterAll(() => editor.destroy());

const read = (source: string) => {
  const doc = editor.schema.nodeFromJSON(readDocument(source));
  doc.check();
  return doc;
};

// What a reader of the note sees, after the one change a round trip may make.

interface Char {
  c: string;
  code: boolean;
  link: string;
  emphasis: string[];
}

function characters(block: Node, cell: boolean): Char[] {
  const chars: Char[] = [];
  block.forEach((child) => {
    const link = child.marks.find((mark) => mark.type.name === 'link')?.attrs.href as string;
    const code = child.marks.some((mark) => mark.type.name === 'code');
    const emphasis = child.marks
      .map((mark) => mark.type.name)
      .filter((name) => ['bold', 'italic', 'strike'].includes(name));
    const mark = { code, link: link ?? '', emphasis };
    if (child.type.name === 'image') {
      const { src, alt, title } = child.attrs;
      const c = `[image ${src} ${(alt ?? '').replace(/[\r\n]+/g, ' ')} ${title ?? ''}]`;
      chars.push({ ...mark, code: false, emphasis: [], c });
    } else if (child.type.name === 'hardBreak') {
      chars.push({ c: '\n', code: false, link: '', emphasis: [] });
    } else {
      // A link to its own text is one the reader makes by itself.
      const text = child.text!.trim();
      const own = [text, `mailto:${text}`, `http://${text}`].includes(link);
      for (const c of child.text!.replace(/\r\n?/g, '\n')) {
        chars.push({ ...mark, c, link: own ? '' : mark.link });
      }
    }
  });
  // GFM cannot hold `\|` inside code in a table.
  if (cell)
    chars.forEach((char, i) => chars[i + 1]?.c === '|' && char.c === '\\' && (char.code = false));
  // `marked` misreads some link labels whose code holds a backtick or `\[`; the text stays.
  for (let i = 0; i < chars.length; i++) {
    let j = i;
    while (chars[j]?.code && chars[j]!.link && chars[j]!.link === chars[i]!.link) j++;
    const run = chars.slice(i, j).map((char) => char.c);
    if (/`|\\[[\]]/.test(run.join(''))) {
      for (; i < j; i++) chars[i]!.code = false;
    }
    i = Math.max(i, j - 1);
  }
  return chars;
}

/** Indentation becomes no-break spaces and blanks at the end of a line go. */
function lines(chars: Char[]): Char[] {
  const out: Char[] = [];
  let line: Char[] = [];
  const end = () => {
    while (line.length && !line.at(-1)!.code && /^[ \t]$/.test(line.at(-1)!.c)) line.pop();
    let i = 0;
    while (line[i] && !line[i]!.code && /^[ \t\u00a0]$/.test(line[i]!.c)) {
      const width = line[i]!.c === '\t' ? 4 : 1;
      line.splice(i, 1, ...Array.from({ length: width }, () => ({ ...line[i]!, c: ' ' })));
      i += width;
    }
    out.push(...line);
    line = [];
  };
  for (const char of chars) {
    if (char.c === '\n') {
      end();
      out.push({ c: '\n', code: false, link: '', emphasis: [] });
    } else line.push({ ...char, c: char.c === '\u00a0' ? ' ' : char.c });
  }
  end();
  const blank = out.every((char) => !char.code && !char.link && /^\s$/.test(char.c));
  return blank ? [] : out;
}

// Emphasis can be spelled wherever it starts and ends between words.
const CJK = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\u3000-\u303f\uff00-\uffef]/u;

function betweenWords(chars: Char[]): boolean {
  const blank = (char?: Char) => !char || (!char.code && /^\s$/.test(char.c));
  return chars.every((char, i) => {
    const previous = chars[i - 1];
    if (CJK.test(char.c) && char.emphasis.length) return false;
    // `marked` loses its place after a code span that ends in a backslash.
    if (char.code && char.c === '\\' && !chars[i + 1]?.code && char.emphasis.length) return false;
    if (!previous || previous.emphasis.join() === char.emphasis.join()) return true;
    return blank(previous) || blank(char);
  });
}

interface Outline {
  shape: string;
  /** Emphasis of every visible character, which may only narrow. */
  emphasis: { marks: string[]; exact: boolean }[];
}

function outline(doc: Node): Outline {
  const emphasis: Outline['emphasis'] = [];
  const text = (block: Node, cell = false) => {
    const chars = lines(characters(block, cell));
    const exact = betweenWords(chars);
    for (const char of chars) {
      if (!/\s/.test(char.c)) emphasis.push({ marks: char.emphasis, exact });
    }
    // A link over blanks only is nothing to see.
    return chars.map(({ c, code, link }) => [c, code, /\s/.test(c) ? '' : link]);
  };
  const isEmpty = (block: Node) =>
    block.type.name === 'paragraph' && !lines(characters(block, false)).length;

  function walk(node: Node): unknown {
    const name = node.type.name;
    if (name === 'paragraph') return [name, text(node)];
    if (name === 'heading') {
      return [name, node.attrs.level, text(node)];
    }
    if (name === 'codeBlock') {
      const language = String(node.attrs.language ?? '').replace(/\s+/g, ' ');
      return [name, language.trim(), node.textContent];
    }
    if (name === 'table') {
      const rows = node.children.map((row) => row.children);
      const columns = Math.max(...rows.map((row) => row.length));
      return [
        name,
        rows.map((row) =>
          Array.from({ length: columns }, (_, i) => (row[i] ? text(row[i]!.child(0), true) : [])),
        ),
      ];
    }
    const attrs = name === 'orderedList' ? node.attrs.start : node.attrs.checked;
    return [name, attrs, node.children.map(walk)];
  }

  const blocks = [...doc.children];
  while (blocks.length && isEmpty(blocks.at(-1)!)) blocks.pop();
  return { shape: JSON.stringify(blocks.map(walk)), emphasis };
}

const narrowed = { emphasis: 0, characters: 0 };

/** The Markdown of a note says what the note says, and opens in rich view again. */
function expectStored(doc: Node, how: () => string) {
  const stored = writeDocument(doc);
  const context = () => `${how()}\n${JSON.stringify(stored)}`;
  expect(serializeMarkdown(doc.toJSON() as JSONContent), context()).toBe(stored);

  const back = read(stored);
  const [before, after] = [outline(doc), outline(back)];
  expect(after.shape, context()).toBe(before.shape);
  after.emphasis.forEach(({ marks }, i) => {
    const meant = before.emphasis[i]!;
    if (meant.exact) expect([...marks].sort(), context()).toEqual([...meant.marks].sort());
    else {
      narrowed.characters++;
      if (marks.length < meant.marks.length) narrowed.emphasis++;
      for (const mark of marks) expect(meant.marks, context()).toContain(mark);
    }
  });

  expect(isLossless(stored), context()).toBe(true);
  // And it stays that way.
  expect(outline(read(writeDocument(back))), context()).toEqual(after);
}

// Editing as a user can.

const TYPED = [
  ...['- ', '* ', '+ ', '1. ', '7. ', 'a. ', 'iv) ', '[ ] ', '[x] ', '# ', '### ', '##### ', '> '],
  ...['``` ', '```js ', '---', '___ ', '**b** ', '*i* ', '~~s~~ ', '`c` ', 'www.a.io ', 'J. K. '],
];

const HTML = [
  '<p>a<br>b</p><p></p><p>c</p>',
  '<h2>a<br>b</h2>',
  '<ul><li></li><li><p>x</p><pre><code>  y\n\tz</code></pre></li></ul>',
  '<ol type="a" start="3"><li>x</li></ol><ol start="-4"><li>y</li></ol>',
  '<table><tr><td><h1>a</h1><ul><li>b</li></ul></td><td colspan="2">c</td></tr></table>',
  '<table><tr><td>x</td></tr><tr><th>y</th></tr></table>',
  '<p><a href="https://a.io"><b>bo</b> <code>co</code></a> tail</p>',
  '<blockquote></blockquote><hr><hr>',
  '<p>  lead\tand trail  </p><p><img src="a b.png" alt="x*y"></p>',
];

const at = <T>(list: readonly T[], i: number) => list[i % list.length]!;

function cursors(doc: Node) {
  const found: { from: number; size: number }[] = [];
  doc.descendants((child, pos) => {
    if (child.isTextblock) found.push({ from: pos + 1, size: child.content.size });
  });
  return found;
}

const clipboard = (text: string) =>
  ({ clipboardData: { getData: (type: string) => (type === 'text/plain' ? text : '') } }) as never;

function paste(target: Editor, text: string) {
  const event = clipboard(text);
  if (!pasteMarkdown(target.view, event)) target.view.pasteText(text, event);
}

function edits(random: ReturnType<typeof randomness>) {
  const { below, pick, chance } = random;
  const select = () => {
    const places = cursors(editor.state.doc);
    if (!places.length) return 'select nothing';
    const first = pick(places);
    const from = first.from + below(first.size + 1);
    const second = chance(0.7) ? first : pick(places);
    const to = chance(0.4) ? second.from + below(second.size + 1) : from;
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)),
    );
    return `select ${from} ${to}`;
  };
  const type = (text: string) => {
    for (const char of text) {
      const { from, to } = editor.state.selection;
      const insert = () => editor.state.tr.insertText(char, from, to);
      const handled = editor.view.someProp('handleTextInput', (handle) =>
        handle(editor.view, from, to, char, insert),
      );
      if (!handled) editor.view.dispatch(insert());
    }
    return `type ${JSON.stringify(text)}`;
  };
  const run = (name: string, command: () => boolean) => () => {
    command();
    return name;
  };
  const chain = () => editor.chain();

  const commands = [
    run('bold', () => chain().toggleBold().run()),
    run('italic', () => chain().toggleItalic().run()),
    run('strike', () => chain().toggleStrike().run()),
    run('code', () => chain().toggleCode().run()),
    run('link', () =>
      chain()
        .setLink({ href: pick(HREFS) })
        .run(),
    ),
    run('unlink', () => chain().unsetLink().run()),
    run('bullets', () => chain().toggleBulletList().run()),
    run('numbers', () => chain().toggleOrderedList().run()),
    run('tasks', () => chain().toggleTaskList().run()),
    run('quote', () => chain().toggleBlockquote().run()),
    run('code block', () => chain().toggleCodeBlock().run()),
    run('heading', () =>
      chain()
        .toggleHeading({ level: at([1, 2, 3], below(3)) as 1 })
        .run(),
    ),
    run('rule', () => chain().setHorizontalRule().run()),
    run('table', () => chain().insertTable({ rows: 2, cols: 2, withHeaderRow: true }).run()),
    run('row before', () => chain().addRowBefore().run()),
    run('row after', () => chain().addRowAfter().run()),
    run('column before', () => chain().addColumnBefore().run()),
    run('delete row', () => chain().deleteRow().run()),
    run('delete column', () => chain().deleteColumn().run()),
    run('undo', () => chain().undo().run()),
    ...['Enter', 'Enter', 'Shift-Enter', 'Backspace', 'Delete', 'Tab', 'Shift-Tab'].map((key) =>
      run(key, () => editor.commands.keyboardShortcut(key)),
    ),
  ];

  return () => {
    const choice = below(10);
    if (choice < 2) return select();
    if (choice === 2) return type(pick(TYPED));
    if (choice === 3) return type(pick(WORDS));
    if (choice === 4) {
      const text = pick(WORDS);
      editor.view.dispatch(editor.state.tr.insertText(text));
      return `insert ${JSON.stringify(text)}`;
    }
    if (choice === 5 && chance(0.5)) {
      const text = markdown(random)();
      paste(editor, text);
      return `paste ${JSON.stringify(text)}`;
    }
    if (choice === 5) {
      const html = pick(HTML);
      editor.view.pasteHTML(html, clipboard(''));
      return `paste ${html}`;
    }
    return pick(commands)();
  };
}

describe('what the editor can create, Markdown can store', () => {
  it('round-trips every document reached by editing', { timeout: 600_000 }, () => {
    const random = randomness(SEED);
    const { document: note } = documents(random);
    const edit = edits(random);

    for (let i = 0; i < EDITED_NOTES; i++) {
      // Some start from nothing, as a new note does.
      const start = i % 4 ? note() : { type: 'doc', content: [{ type: 'paragraph' }] };
      editor.commands.setContent(start);
      const log: string[] = [];
      const how = () => `note ${i}: ${JSON.stringify(start)}\n${log.join('; ')}`;
      expectStored(editor.state.doc, how);
      for (let round = 0; round < 3; round++) {
        for (let step = 0; step < 5; step++) {
          try {
            log.push(edit());
          } catch (error) {
            // TipTap's own commands give up on a few positions, leaving the note as it was.
            log.push(String(error));
            // A command that throws while capturing leaves TipTap deaf: start a new editor.
            const kept = editor.getJSON();
            editor.destroy();
            editor = newEditor();
            editor.commands.setContent(kept);
            if (import.meta.env.VITE_RUNS) console.log('THREW', String(error));
          }
        }
        expectStored(editor.state.doc, how);
      }
    }
    // Beside punctuation or in CJK text, delimiters that nothing can spell are rare.
    const rate = narrowed.emphasis / narrowed.characters;
    console.log(
      `emphasis narrowed: ${narrowed.emphasis} of ${narrowed.characters} characters`,
      `in lines where it starts or ends inside a word, beside punctuation or in CJK`,
    );
    expect(rate).toBeLessThan(0.05);
  });
});

const PLAIN = [
  'Important:',
  'bring',
  'the',
  'red',
  'folder',
  'tomorrow.',
  'a',
  '"one"',
  '(two)',
  '5',
];

describe('emphasis that starts and ends between words', () => {
  it('is stored exactly, however the marks cross, nest or touch', { timeout: 600_000 }, () => {
    const { below, pick, chance, times } = randomness(SEED);
    const paragraph = (): JSONContent => {
      const words = times(3 + below(6), () => pick(PLAIN));
      // Each word and each space after one is a piece a selection can start or end at.
      const pieces = words.flatMap((word) => [word, ' ']).slice(0, -1);
      const marks = pieces.map(() => new Set<string>());
      for (const mark of times(2 + below(2), () => pick(['bold', 'italic', 'strike']))) {
        const from = below(pieces.length);
        const to = from + 1 + below(pieces.length - from);
        for (let i = from; i < to; i++) marks[i]!.add(mark);
      }
      const code = chance(0.2) ? below(words.length) * 2 : -1;
      const link = chance(0.3) ? [below(words.length) * 2, 1 + 2 * below(2)] : [-1, 0];
      const content = pieces.map((text, i) => {
        const all: NonNullable<JSONContent['marks']> = [...marks[i]!].map((type) => ({ type }));
        if (i === code) all.push({ type: 'code' });
        if (i >= link[0]! && i < link[0]! + link[1]!) {
          all.push({ type: 'link', attrs: { href: 'https://a.io' } });
        }
        return { type: 'text', text, marks: all };
      });
      return { type: 'paragraph', content };
    };
    const wrap: ((inner: JSONContent) => JSONContent)[] = [
      (inner) => inner,
      (inner) => ({ ...inner, type: 'heading', attrs: { level: 2 } }),
      (inner) => ({ type: 'bulletList', content: [{ type: 'listItem', content: [inner] }] }),
      (inner) => ({ type: 'blockquote', content: [inner] }),
      (inner) => ({
        type: 'table',
        content: [{ type: 'tableRow', content: [{ type: 'tableHeader', content: [inner] }] }],
      }),
    ];

    let marked = 0;
    for (let i = 0; i < EXACT_LINES; i++) {
      const doc = editor.schema.nodeFromJSON({ type: 'doc', content: [pick(wrap)(paragraph())] });
      const stored = writeDocument(doc);
      const [meant, got] = [outline(doc), outline(read(stored))];
      const context = JSON.stringify([doc.toJSON(), stored]);
      expect(got.shape, context).toBe(meant.shape);
      expect(
        got.emphasis.map(({ marks }) => [...marks].sort()),
        context,
      ).toEqual(meant.emphasis.map(({ marks }) => [...marks].sort()));
      marked += meant.emphasis.filter(({ marks }) => marks.length > 1).length;
    }
    // The lines did have marks on top of each other.
    expect(marked).toBeGreaterThan(EXACT_LINES);
  });

  it.each([
    [
      '<strong>Important</strong>: bring <strong>the red <em>folder</em></strong><em> tomorrow</em>.',
      '**Important**: bring **the red *folder*** *tomorrow*.',
    ],
    ['<strong>one two <em>three </em></strong><em>four</em>', '**one two *three*** *four*'],
    ['<s>a <strong>b </strong></s><strong>c</strong>', '~~a **b**~~ **c**'],
  ])('stores %j', (html, stored) => {
    expect(htmlToMarkdown(`<p>${html}</p>`)).toBe(stored);
  });

  it('drops emphasis only where it cannot be spelled', () => {
    // Nothing can italicise the middle of a CJK sentence after a full stop.
    const stored = htmlToMarkdown(
      '<p><strong>kept</strong> テ<em>。テ</em>テ <s>also kept</s></p>',
    );
    expect(stored).toContain('**kept**');
    expect(stored).toContain('~~also kept~~');
  });
});

const TABLE = '<table><tbody><tr><th><p>h</p></th></tr><tr><td><p>c</p></td></tr></tbody></table>';

// One document for each way a note used to reopen differently.
describe('notes that once reopened differently', () => {
  it.each([
    '<ul><li><p></p></li></ul>',
    '<ul><li><p></p></li><li><p>milk</p></li></ul>',
    '<ul><li><p>a</p><ul><li><p></p></li></ul></li></ul>',
    '<ul><li><p>a</p><ol><li><p></p></li></ol></li></ul>',
    '<ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p></p></li></ul>',
    '<p>J. K. Rowling wrote it</p><p>p. 45 has it</p><p>a) then</p><p>iv. last</p>',
    '<p><a href="https://x.io/~me">https://x.io/~me</a> <a href="https://x.io/Foo_(bar)">https://x.io/Foo_(bar)</a></p>',
    '<p><a href="https://x.io"><code>Vec</code></a><code>&lt;T&gt;</code></p>',
    '<p>[[Plan]] [^1] [!note] paid $5 for file_a and $10 for b</p>',
    '<hr><p>a</p><hr><p>b</p>',
    '<ul><li><p>a</p></li></ul><ul data-type="taskList"><li data-type="taskItem"><p>b</p></li></ul>',
    '<p><strong><a href="https://x.io">title</a></strong> <strong><a href="https://x.io">https://x.io</a></strong></p>',
    '<ul><li><p>a</p></li></ul><ul><li><p>b</p></li></ul><ol><li><p>c</p></li></ol><ol><li><p>d</p></li></ol>',
    '<ol><li><p>a</p><pre><code>  x\n    y</code></pre></li></ol>',
    '<ol start="100"><li><p>a</p><ol><li><p>b</p><pre><code>  x\n    y</code></pre></li></ol></li></ol>',
    '<p>\ue000\ue001\ue002\ue003\ue004\ue005</p>',
    '<p><a href="my file).md">x</a></p>',
    `<ol><li><p>a</p>${TABLE}</li></ol>`,
    `<ul data-type="taskList"><li data-type="taskItem"><p>a</p>${TABLE}</li></ul>`,
    `<ul><li><p>a</p>${TABLE}</li></ul>`,
    `<blockquote><ul><li><p>a</p>${TABLE}</li></ul></blockquote>`,
  ])('stores %j', (html) => {
    const editor = newEditor();
    editor.commands.setContent(html);
    const stored = writeDocument(editor.state.doc);
    expect(isLossless(stored), stored).toBe(true);
    // Reopened in an editor, which keeps an empty line after a list or table.
    const reopened = newEditor();
    reopened.commands.setContent(readDocument(stored));
    expect(reopened.getJSON(), stored).toEqual(editor.getJSON());
    editor.destroy();
    reopened.destroy();
  });
});

/** Words and numbers, and addresses a link merely repeats. */
const wording = (source: string) => {
  const text = unescaped(source)
    .replace(/^((?:[ \t>]|(?:[-+*]|\d{1,9}[.)])[ \t])*)\[[ xX]\](?=\s|$)/gm, '$1')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/\[([^\]\n]+)\]\(<?(?:https?:\/\/|mailto:)?\1>?\)/g, '$1');
  const area = document.createElement('textarea');
  area.innerHTML = text.replace(/</g, '&lt;');
  // Everything that is not a blank or ASCII punctuation: symbols and emoji count.
  return area.value.match(/[^\s!-/:-@[-`{-~]/gu)?.join('') ?? '';
};

const LIST_NUMBER = /(?<=^(?:[ \t>]|(?:[-+*]|\d{1,9}[.)])[ \t])*)\d{1,9}(?=[.)](?:\s|$))/gm;
// A line or paragraph separator is a blank here, though `^` would take it for a new line.
const unescaped = (text: string) =>
  text.replace(/[\u2028\u2029]/g, ' ').replace(/\\(?=[^\p{L}\p{N}\s])/gu, '');

/** Nothing that carries content differs, save that `1. 1. 1.` is counted up on purpose. */
function expectSameWording(written: string, pasted: string) {
  const [stored, source] = [unescaped(written), unescaped(pasted)];
  const context = JSON.stringify([pasted, written]);
  if (wording(stored) === wording(source)) return;

  const numbers = (text: string) => (text.match(LIST_NUMBER) ?? []).map(Number);
  const [before, after] = [numbers(source), numbers(stored)];
  const counted = after.map(
    (n, i) =>
      n !== before[i] &&
      before.slice(0, i).includes(before[i]!) &&
      after.slice(0, i).includes(n - 1),
  );
  const mask = (text: string) => {
    let i = 0;
    return text.replace(LIST_NUMBER, (number) => (counted[i++] ? '' : number));
  };
  expect(wording(mask(stored)), context).toBe(wording(mask(source)));
}

describe('rich mode never deletes text it was not shown', () => {
  it('keeps every letter of any text it calls lossless', { timeout: 600_000 }, () => {
    const random = randomness(SEED);
    const text = markdown(random);
    let lossless = 0;
    for (let i = 0; i < FOREIGN_TEXTS; i++) {
      const source = text();
      if (!isLossless(source)) continue;
      lossless++;
      const stored = writeDocument(read(source));
      expectSameWording(stored, source);
    }
    // Refusing everything would pass the check above.
    expect(lossless).toBeGreaterThan(FOREIGN_TEXTS / 5);
  });

  // Written the way package READMEs are. The full run over node_modules is not committed.
  it.each([
    '# Install\n\n```sh\nnpm i left-pad --save\n```\n\nRequires Node >= 18.',
    '## API\n\n### `pad(text, width = 2)`\n\n- **text** `string`: the input\n- _width_ (optional), see [the docs](https://x.io/a_(b)#pad)',
    '| Option | Default | Notes |\n| :----- | :-----: | ----: |\n| `deep` | `false` | a \\| b |',
    '[![npm](https://img.shields.io/npm/v/x.svg)](https://www.npmjs.com/package/x)\n[![ci](https://x.io/ci.svg)](https://x.io/ci)',
    '1. Fork it\n2. Create your branch (`git checkout -b my-feature`)\n3. Open a pull request\n\n> Thanks &amp; enjoy! &copy; 2026',
    '* [x] tests\n* [ ] docs\n\n---\n\nMIT © J. K. Author <author@example.com>',
    '- plain point\n- [ ] and a task in the same list',
  ])('opens README text %# and keeps every letter', (source) => {
    expect(isLossless(source)).toBe(true);
    expect(contentOf(serializeMarkdown(readDocument(source)))).toBe(contentOf(source));
  });

  it.each([
    '<!DOCTYPE html>\n<html>\n<head>\n<script>\nvar a = 1;\n</script>\n</head>\n</html>',
    'Put the script before </body> and the title in <head>.',
    '<?php echo 1; ?>',
    '<style>\nbody {}\n</style>\n\ntext',
    '<script>\nrun()\n</script>',
    '<![CDATA[ data ]]>',
    'wrap in <tr> please',
    'a </b> c',
    '| Item | Qty |\n|---|---|\n| Milk | 2 | from the farm shop |',
    'x\n\n<!-- hidden -->',
    '| a | b |\n| --- | --- |\n| 5 | | 2 |\n\n- [x] 2) w',
  ])('refuses %j', (source) => {
    expect(isLossless(source)).toBe(false);
  });
});

/** The characters that carry content: no blanks, no ASCII punctuation. */
const solid = (text: string) => text.match(/[^\s!-/:-@[-`{-~]/gu) ?? [];

/** All that a document holds, in the order Markdown says it. */
function heldBy(node: JSONContent): string {
  const attrs = node.attrs ?? {};
  if (node.type === 'image') return `${attrs.alt} ${attrs.src} ${attrs.title}`;
  const children = node.content ?? [];
  const inner = children.map((child, i) => {
    // A number that begins a list may be all that is left of it in the text.
    const number = node.type === 'orderedList' ? `${(attrs.start ?? 1) + i} ` : '';
    const link = child.marks?.find((mark) => mark.type === 'link')?.attrs;
    const next = children[i + 1]?.marks?.find((mark) => mark.type === 'link')?.attrs;
    const after = link && link.href !== next?.href ? ` ${link.href} ${link.title} ` : '';
    return number + heldBy(child) + after;
  });
  const text = node.text ?? inner.join(node.content?.[0]?.type === 'text' ? '' : '\n');
  return `${attrs.language ?? ''}\n${text}`.replace(/\bnull\b/g, '');
}

/** Code keeps its entities as typed, so both sides are read the same way. */
function entities(text: string): string {
  const area = document.createElement('textarea');
  area.innerHTML = text
    .replace(/&(?!#\d+;|#x[\da-f]+;|[a-z][\da-z]*;)/gi, '&amp;')
    .replace(/</g, '&lt;');
  return area.value;
}

/** What the source says, the markup that is made of letters taken out. */
function saidBy(source: string): string {
  return entities(
    source
      .replace(/[\u2028\u2029]/g, ' ')
      .replace(/<br\s*\/?>/gi, ' ')
      // Two links to one address, side by side, are one link.
      .replace(/\]\(([^()\s]*)\)(?=\[[^[\]]*\]\(\1\))/g, ']')
      .replace(/^((?:[ \t>]|(?:[-+*]|\d{1,9}[.)])[ \t])*)\[[ xX]\](?=\s|$)/gm, '$1')
      .replace(/(?<=^(?:[ \t>]|(?:[-+*]|\d{1,9}[.)])[ \t])*)\d{1,9}(?=[.)](?:\s|$))/gm, ''),
  );
}

// Shapes the random lines do not reach.
const AWKWARD = [
  '| a | b |\n|---|---|\n| 1 | 2 | three | **four** |',
  '| a |\n|---|\n| ✅ | ❌ € ★★ ??? |',
  '- [ ] a\n\n  [ ] b',
  '- [x] a\n\n  [x] b\n- [ ] c',
  '1. [x] a\n\n2. [ ] b',
  '1. [x] a\n2. [x] b',
  '- [ ]\n\n  [x] c',
  '![a ![b](c "d") [e](f)](g)',
  '[a]: /x "t"\n\n[a]: /y\n\n[a]',
  '1. B\n2. C\n5. A\n8. D',
  '# config\nserver:\n  port: 1\n  <b>x</b> <!-- y -->',
  '- a\n\n      code\n\n  <div>b</div>',
  'a[^1]\n\n[^1]: note',
  '```js title=x\ny\n```',
];

describe('a forced switch can only lose formatting', () => {
  it('keeps every character of any Markdown, refused or not', { timeout: 600_000 }, () => {
    const random = randomness(SEED);
    const line = markdown(random);
    const sources = [
      ...AWKWARD,
      ...Array.from({ length: SOURCES }, () =>
        random.chance(0.2) ? `${random.pick(AWKWARD)}\n\n${line()}` : line(),
      ),
    ];
    for (const source of sources) {
      const found = solid(entities(heldBy(readDocument(source))));
      let next = 0;
      const wanted = solid(saidBy(source));
      for (const char of found) if (char === wanted[next]) next++;
      expect(wanted.slice(next, next + 10), JSON.stringify([source, readDocument(source)])).toEqual(
        [],
      );
    }
  });
});

describe('what rich mode refuses, and why', () => {
  it.each([
    ['---\ntitle: x\n---', 'front matter'],
    ['wrap in <tr> please', 'html'],
    ['[a]: /x', 'link definition'],
    // The only check that sees that the line break cannot stay in a heading.
    ['# a<br>b', 'formatting'],
    ['1. B\n2. C\n5. A\n8. D', 'list numbers'],
    ['1990. Born\n2012. Graduated\n2015. Married', 'list numbers'],
    ['| Task | Mon |\n|---|---|\n| Milk | ✅ | ❌ |', 'table cells'],
    ['| Task |\n|---|\n| Milk | - |', 'table cells'],
    // The separator must not hide the table from the check.
    ['| `\u2028` |\n|---|\n| 1 | 2 |', 'table cells'],
    ['# config\nserver:\n  port: 1', 'indentation'],
    ['Outline\n  one\n    two', 'indentation'],
    ['- a\n\n  b\n    c', 'indentation'],
    ['Euler: \\(x\\) and \\[x\\]', 'escapes'],
    ['a \\. b', 'escapes'],
    ['- [ ] a\n\n  [ ] b', 'formatting'],
    ['$$ x $$', 'fragile syntax'],
  ])('refuses %j for its %s', (source, reason) => {
    expect(whyNot(source)).toBe(reason);
  });

  it.each([
    '1. a\n1. b\n1. c',
    '7. a\n8. b',
    '- a\n  continued\n- b\n\n  more of b',
    '> a\n> b',
    '- [ ] \n- [x] ',
    'H~2~O and ~~x~~',
    'ann@ex.com\\\nann@ex.com',
    '| a |\n|---|\n| b |',
  ])('accepts %j', (source) => {
    expect(whyNot(source)).toBeUndefined();
    expect(whyNot(writeDocument(read(source)))).toBeUndefined();
  });

  it('reads a box with nothing after it as a task', () => {
    expect(readDocument('- [ ] ').content?.[0]?.type).toBe('taskList');
    // Not in code.
    expect(readDocument('    - [ ]').content?.[0]?.content?.[0]?.text).toBe('- [ ]');
  });

  it.each(['\u2028', '\u2029'])('keeps a separator %j in a heading and a table', (mark) => {
    const paragraph = { type: 'paragraph', content: [{ type: 'text', text: `a${mark}b` }] };
    const cell = (type: string) => ({
      type: 'tableRow',
      content: [{ type, content: [paragraph] }],
    });
    const doc = editor.schema.nodeFromJSON({
      type: 'doc',
      content: [
        { ...paragraph, type: 'heading', attrs: { level: 1 } },
        { type: 'table', content: [cell('tableHeader'), cell('tableCell'), cell('tableCell')] },
      ],
    });
    expectStored(doc, () => mark);
  });

  it('drops an empty table on import', () => {
    expect(htmlToMarkdown('<p>a</p><table><tr><td> </td></tr></table>')).toBe('a');
  });

  it('caps what would nest too deep for the editor', () => {
    expect(() => read(`${'>'.repeat(3000)} a`)).not.toThrow();
  });
});

/** The editor's text, blank lines and the spaces at their edges aside. */
const visible = (doc: Node) =>
  doc
    .textBetween(0, doc.content.size, '\n', '\n')
    .replaceAll('\u00a0', ' ')
    .split(/\r\n?|\n/)
    .join('\n');

describe('paste never changes text silently', () => {
  it(
    'inserts the text as it is, or converts it without losing a letter',
    { timeout: 600_000 },
    () => {
      const random = randomness(SEED);
      const text = markdown(random);
      let literal = 0;
      for (let i = 0; i < PASTES; i++) {
        const pasted = text();
        editor.commands.setContent({ type: 'doc', content: [{ type: 'paragraph' }] });
        paste(editor, pasted);
        const shown = visible(editor.state.doc);
        const lines = pasted
          .replaceAll('\u00a0', ' ')
          .split(/\r\n?|\n/)
          .join('\n');
        // The editor adds an empty line after a block that cannot be typed past.
        if (shown === lines || shown === `${lines}\n`) literal++;
        else {
          expect(isLossless(pasted), JSON.stringify([pasted, shown])).toBe(true);
          expectSameWording(writeDocument(editor.state.doc), pasted);
        }
      }
      expect(literal).toBeGreaterThan(PASTES / 5);
    },
  );

  it.each([
    ['# t\n\n* a\n+ b', ['heading', 'bulletList', 'bulletList']],
    ['1) a\n2) b', ['orderedList']],
    ['|a|b|\n|:-|--:|\n|1|2|', ['table']],
    ['# t\n`__init__` is **bold**', ['heading', 'paragraph']],
  ])('converts %j', (pasted, blocks) => {
    editor.commands.setContent({ type: 'doc', content: [{ type: 'paragraph' }] });
    paste(editor, pasted);
    const types = editor.state.doc.children.map((child) => child.type.name);
    expect(types.slice(0, blocks.length)).toEqual(blocks);
  });

  it('pastes what is too deep for the parser as text', () => {
    editor.commands.setContent({ type: 'doc', content: [{ type: 'paragraph' }] });
    expect(() => paste(editor, `${'>'.repeat(20000)} a`)).not.toThrow();
  });

  it('pastes into a code block as it is', () => {
    editor.commands.setContent({ type: 'doc', content: [{ type: 'codeBlock' }] });
    paste(editor, '1. a\n2. **b**');
    expect(editor.state.doc.firstChild?.type.name).toBe('codeBlock');
    expect(editor.state.doc.firstChild?.textContent).toBe('1. a\n2. **b**');
  });

  it.each([
    '__init__',
    '2 * 3 * 4',
    'a\\|b',
    'J. K. Rowling wrote it',
    '[r]: https://a.io',
    '# Setup\nPut the script before </body>, title in <head>',
    '**bold** and [a](https://a.io)',
    '# add numbers\ndef __init__(self, a, b):\n    self.x = a*b*2',
    '# setup\ndef __init__(self):',
    '# config\nserver:\n  port: 1',
    '- a\n\n    code',
    '# t\n\\(x\\)',
    '1990. Born\n2012. Graduated',
    '- a\n  _b_',
  ])('keeps %j as it was copied', (pasted) => {
    editor.commands.setContent({ type: 'doc', content: [{ type: 'paragraph' }] });
    paste(editor, pasted);
    expect(visible(editor.state.doc)).toBe(pasted);
  });
});
