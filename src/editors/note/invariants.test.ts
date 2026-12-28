// @vitest-environment jsdom
import { Editor, type JSONContent } from '@tiptap/core';
import type { Node } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HREFS, WORDS, documents, markdown, randomness } from './arbitrary';
import { noteExtensions } from './extensions';
import {
  isLossless,
  letters,
  parseMarkdown,
  serializeDocument,
  serializeMarkdown,
} from './markdown';
import { pasteMarkdown } from './paste';

// Set higher to search; the committed counts keep the run short.
const RUNS = Number(import.meta.env.VITE_RUNS ?? 1);
const SEED = Number(import.meta.env.VITE_SEED ?? 1);
const EDITED_NOTES = 120 * RUNS;
const FOREIGN_TEXTS = 1500 * RUNS;
const PASTES = 600 * RUNS;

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
  const doc = editor.schema.nodeFromJSON(parseMarkdown(source));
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
      const own = [child.text, `mailto:${child.text}`, `http://${child.text}`].includes(link);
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

interface Outline {
  shape: string;
  /** Emphasis of every visible character, which may only narrow. */
  emphasis: string[][];
}

function outline(doc: Node): Outline {
  const emphasis: string[][] = [];
  const text = (block: Node, cell = false) => {
    const chars = lines(characters(block, cell));
    for (const char of chars) if (!/\s/.test(char.c)) emphasis.push(char.emphasis);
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
  const stored = serializeDocument(doc);
  const context = () => `${how()}\n${JSON.stringify(stored)}`;
  expect(serializeMarkdown(doc.toJSON() as JSONContent), context()).toBe(stored);

  const back = read(stored);
  const [before, after] = [outline(doc), outline(back)];
  expect(after.shape, context()).toBe(before.shape);
  after.emphasis.forEach((marks, i) => {
    narrowed.characters++;
    if (marks.length < before.emphasis[i]!.length) narrowed.emphasis++;
    for (const mark of marks) expect(before.emphasis[i], context()).toContain(mark);
  });

  expect(isLossless(stored), context()).toBe(true);
  // And it stays that way.
  expect(outline(read(serializeDocument(back))), context()).toEqual(after);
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
    // Delimiters that nothing can spell are rare.
    expect(narrowed.emphasis / narrowed.characters).toBeLessThan(0.05);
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
    const stored = serializeDocument(editor.state.doc);
    expect(isLossless(stored), stored).toBe(true);
    // Reopened in an editor, which keeps an empty line after a list or table.
    const reopened = newEditor();
    reopened.commands.setContent(parseMarkdown(stored));
    expect(reopened.getJSON(), stored).toEqual(editor.getJSON());
    editor.destroy();
    reopened.destroy();
  });
});

/** Words and numbers, list numbers aside, and addresses a link merely repeats. */
// Escapes go first, so that both sides have the same numbers taken for list numbers.
const wording = (source: string) => {
  const text = source
    .replace(/\\(?=[^\p{L}\p{N}\s])/gu, '')
    .replace(/^([ \t>]*(?:[-+*][ \t]+)*)\d{1,9}[.)](?=\s|$)/gm, '$1')
    .replace(/^([ \t>]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)*)\[[ xX]\](?=\s|$)/gm, '$1')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/\[([^\]\n]+)\]\(<?(?:https?:\/\/|mailto:)?\1>?\)/g, '$1');
  const area = document.createElement('textarea');
  area.innerHTML = text.replace(/</g, '&lt;');
  return area.value.match(/[\p{L}\p{N}]/gu)?.join('') ?? '';
};

describe('rich mode never deletes text it was not shown', () => {
  it('keeps every letter of any text it calls lossless', { timeout: 600_000 }, () => {
    const random = randomness(SEED);
    const text = markdown(random);
    let lossless = 0;
    for (let i = 0; i < FOREIGN_TEXTS; i++) {
      const source = text();
      if (!isLossless(source)) continue;
      lossless++;
      const stored = serializeDocument(read(source));
      expect(wording(stored), JSON.stringify([source, stored])).toBe(wording(source));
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
    expect(letters(serializeMarkdown(parseMarkdown(source)))).toBe(letters(source));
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
          expect(wording(serializeDocument(editor.state.doc)), JSON.stringify(pasted)).toBe(
            wording(pasted),
          );
        }
      }
      expect(literal).toBeGreaterThan(PASTES / 5);
    },
  );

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
  ])('keeps %j as it was copied', (pasted) => {
    editor.commands.setContent({ type: 'doc', content: [{ type: 'paragraph' }] });
    paste(editor, pasted);
    expect(visible(editor.state.doc)).toBe(pasted);
  });
});
