import { marked } from 'marked';
import { describe, expect, it } from 'vitest';
import docxToMd from './docxToMd';
import htmlToMd from './htmlToMd';
import mdToDocx from './mdToDocx';
import mdToHtml from './mdToHtml';
import { sanitizeHtml } from './sanitize';
import txtToMd from './txtToMd';

const text = async (blob: Promise<Blob>) => (await blob).text();
const fromHtml = (html: string) => text(htmlToMd(new Blob([html]), 'n'));

describe('txt to md', () => {
  it('returns the text as it is, whatever its encoding', async () => {
    expect(await text(txtToMd(new Blob(['# not *escaped*\n']), 'n'))).toBe('# not *escaped*\n');
    expect(await text(txtToMd(new Blob([new Uint8Array([0x63, 0x61, 0x66, 0xe9])]), 'n'))).toBe(
      'café',
    );
  });
});

describe('sanitizeHtml', () => {
  it('removes what can run or load and keeps the structure', () => {
    const html = sanitizeHtml(`<html><head><style>p{}</style><script>x()</script></head><body>
      <h1 onclick="x()" style="color:red" id="a">Hi</h1><script>x()</script><style>*{}</style>
      <iframe src="https://e.example"></iframe><object data="x"></object><svg onload="x()"></svg>
      <a href="javascript:x()">bad</a> <a href=" JAVA\tSCRIPT:x()">worse</a>
      <a href="https://ok.example">ok</a><form><input value="1"><p>kept</p></form>
      <img src="data:image/png;base64,AAAA" alt="inline"><img src="x.png" onerror="x()" alt="local">
      <img src="https://ok.example/c.png" alt="web"></body></html>`);
    expect(html).not.toMatch(/script|style|iframe|object|svg|onclick|onerror|data:|<input|id=/i);
    expect(html).toContain('<h1>Hi</h1>');
    expect(html).toContain('<a>bad</a> <a>worse</a>');
    expect(html).toContain('<a href="https://ok.example">ok</a>');
    expect(html).toContain('<p>kept</p>');
    expect(html).toContain('inlinelocal');
    expect(html).toContain('<img src="https://ok.example/c.png" alt="web">');
  });
});

describe('html to md', () => {
  it('converts structure and drops unsafe parts', async () => {
    const markdown = await fromHtml(
      '<h2>T</h2><p><strong>b</strong> <em>i</em> <a href="https://x.example">l</a></p>' +
        '<ul><li>a<ul><li>b</li></ul></li></ul><blockquote><p>q</p></blockquote>' +
        '<pre><code>1<br>2</code></pre><table><tr><th>h</th></tr><tr><td>c</td></tr></table>' +
        '<script>bad()</script><p><a href="javascript:bad()">j</a></p>',
    );
    expect(markdown).toContain('## T');
    expect(markdown).toContain('**b** *i* [l](https://x.example)');
    expect(markdown).toMatch(/- a\n {2}- b/);
    expect(markdown).toContain('> q');
    expect(markdown).toContain('```\n1\n2\n```');
    expect(markdown).toMatch(/\| h +\|/);
    expect(markdown).not.toMatch(/bad|javascript/);
  });

  it('keeps the state of checkbox lists', async () => {
    const markdown = await fromHtml(
      '<ul><li><input type="checkbox" disabled> open</li>' +
        '<li><p><input type="checkbox" checked> done</p></li></ul>' +
        '<p><input type="checkbox" checked> stray</p>',
    );
    expect(markdown).toContain('- [ ] open');
    expect(markdown).toContain('- [x] done');
    expect(markdown).toContain('☑ stray');
  });

  it('gives an empty note for an empty page', async () => {
    expect(await fromHtml('')).toBe('');
  });
});

describe('html export', () => {
  it('imports again with its tasks and code', async () => {
    const note = '- [ ] a\n- [x] b\n\n```js\ncode\n```';
    const html = await mdToHtml(new Blob([note]), 'n');
    expect(await text(htmlToMd(html, 'n'))).toBe(note);
  });
});

describe('docx to md', () => {
  it('brings an exported note back', async () => {
    const note = [
      '# Title',
      'Some **bold**, *italic*, ~~struck~~ and `code` [link](https://example.com).',
      '- one\n- two\n  - three',
      '1. first\n2. second',
      '> quoted',
      '```\nline 1\n  line 2\n```',
      '| Name | Qty |\n| --- | --- |\n| Tea | 2 |',
    ].join('\n\n');
    const docx = await mdToDocx(new Blob([note]), 'n');
    const markdown = await text(docxToMd(docx, 'n'));
    for (const part of [
      '# Title',
      'Some **bold**, *italic*, ~~struck~~ and `code` [link](https://example.com).',
      '- one\n- two\n  - three',
      '1. first\n2. second',
      '> quoted',
      '```\nline 1\n  line 2\n```',
    ]) {
      expect(markdown).toContain(part);
    }
    expect(markdown).toMatch(/\| Name +\| Qty +\|/);
    expect(markdown).toMatch(/\| Tea +\| 2 +\|/);
  });

  it('keeps the alt text of pictures, never their data', async () => {
    const { Document, ImageRun, Packer, Paragraph } = await import('docx');
    const png = Uint8Array.from(
      atob(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpkIQAAAABJRU5ErkJggg==',
      ),
      (c) => c.charCodeAt(0),
    );
    const image = new ImageRun({
      type: 'png',
      data: png,
      transformation: { width: 10, height: 10 },
      altText: { name: 'n', description: 'a red dot', title: 't' },
    });
    const doc = new Document({ sections: [{ children: [new Paragraph({ children: [image] })] }] });
    const markdown = await text(docxToMd(await Packer.toBlob(doc), 'n'));
    expect(markdown).toBe('a red dot');
  });
});

const links = (markdown: string) => {
  const found: string[] = [];
  marked.walkTokens(marked.lexer(markdown), (token) => {
    if (token.type === 'link' || token.type === 'image') found.push(token.href as string);
    if (token.type === 'html') found.push('raw html');
  });
  return found;
};

/** Inputs that have lost text before, beside ordinary ones. */
const CORPUS = [
  '<ul><li><input type="checkbox"> Buy milk<div>2 litres</div></li></ul>',
  '<ul><li><input type="checkbox">a<ul><li><div>b</div></li></ul></li></ul>',
  '<ul><li><label><input type="checkbox" checked> labelled</label> after</li></ul>',
  '<ul data-type="taskList"><li data-type="taskItem">plain<div>more</div></li></ul>',
  '<table><tr><td>Dear Ann<table><tr><td>Invoice 40</td><td>paid</td></tr></table>Regards</td></tr></table>',
  '<table><tr><td><table><caption>Totals</caption><tr><td>one</td><td><table><tr><td>deep</td></tr></table></td></tr><tr><td>two</td></tr></table></td></tr></table>',
  '<table><caption>Prices</caption><tr><th>h</th></tr><tr><td><ul><li>in a list</li></ul><h3>head</h3><pre>code</pre></td></tr></table>',
  '<p>x = <math><mi>y</mi><mo>+</mo><mn>1</mn></math> end</p>',
  '<h2>a<br>b</h2><dl><dt>term</dt><dd>meaning</dd></dl><figure><figcaption>caption</figcaption></figure>',
  '<details><summary>more</summary>hidden</details><div>one<div>two</div>three</div>',
];

describe('html import keeps its text', () => {
  it.each(CORPUS)('of %s', async (html) => {
    const markdown = (await fromHtml(html)).replace(/\\/g, '');
    const { body } = new DOMParser().parseFromString(sanitizeHtml(html), 'text/html');
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    const runs: string[] = [];
    while (walker.nextNode()) {
      runs.push(...walker.currentNode.textContent!.split(/\s+/).filter(Boolean));
    }
    expect(runs).not.toEqual([]);
    for (const run of runs) expect(markdown).toContain(run);
  });

  it('keeps a task with all its text, and its state', async () => {
    expect(await fromHtml(CORPUS[0])).toMatch(/^- \[ \] Buy milk\n\n {2}2 litres$/);
    expect(await fromHtml(CORPUS[2])).toMatch(/^- \[x\] labelled after$/);
  });

  it('turns a table inside a table into lines of the outer cell', async () => {
    const markdown = await fromHtml(CORPUS[4]);
    expect(markdown).toContain('Dear Ann<br>Invoice 40 · paid<br>Regards');
    expect(markdown).not.toContain('\\|');
  });

  it('keeps the characters of a formula, without its source', async () => {
    expect(await fromHtml(CORPUS[7])).toBe('x = y+1 end');
    expect(
      await fromHtml(
        '<math><semantics><mi>z</mi><annotation encoding="application/x-tex">zed</annotation></semantics></math>',
      ),
    ).toBe('z');
  });

  it('keeps the blank lines that open a code block', async () => {
    // The first newline after `<pre>` is only layout, as in a browser.
    expect(await fromHtml('<pre>\n\n\nx</pre>')).toBe('```\n\n\nx\n```');
  });

  it('keeps a heading on one line', async () => {
    expect(await fromHtml('<h2>a<br>b</h2>')).toBe('## a b');
  });
});

describe('html import writes safe Markdown', () => {
  it.each([
    ['<a href="https://x.example/a b.pdf">t</a>', 'https://x.example/a%20b.pdf'],
    [
      '<a href="https://ok.example/)[y](javascript:alert(1)">t</a>',
      'https://ok.example/%29[y]%28javascript:alert%281%29',
    ],
    [
      '<a href="https://ok.example" title=\'x") [y](javascript:alert(1)\'>t</a>',
      'https://ok.example',
    ],
    ['<img src="https://ok.example/a (1).png" alt="p">', 'https://ok.example/a%20%281%29.png'],
    [
      '<img src="https://ok.example/c.png" alt="a\n\n&lt;img src=x onerror=alert(1)>">',
      'https://ok.example/c.png',
    ],
  ])('for %s', async (html, href) => {
    expect(links(await fromHtml(html))).toEqual([href]);
  });

  it('keeps no tel: link, which the editor would drop', async () => {
    expect(await fromHtml('<a href="tel:123">call</a>')).toBe('call');
  });

  it('does not write bold twice into a header cell', async () => {
    expect(await fromHtml('<table><tr><th><b>h</b></th></tr></table>')).not.toContain('**');
  });
});

describe('html charset', () => {
  const page = (meta: string, ...bytes: number[]) =>
    new Blob([`<html><head>${meta}</head><body><p>`, new Uint8Array(bytes), '</p></body></html>']);
  const privet = [0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2];

  it.each([
    '<meta charset="windows-1251">',
    '<meta http-equiv="Content-Type" content="text/html; charset=windows-1251">',
  ])('follows %s', async (meta) => {
    expect(await text(htmlToMd(page(meta, ...privet), 'n'))).toBe('Привет');
  });

  it('prefers a BOM, and reads an unknown or UTF-16 label as usual', async () => {
    const bom = new Blob([new Uint8Array([0xef, 0xbb, 0xbf]), '<meta charset=windows-1251>é']);
    expect(await text(htmlToMd(bom, 'n'))).toBe('é');
    for (const label of ['nonsense', 'utf-16']) {
      expect(await text(htmlToMd(page(`<meta charset=${label}>`, 0xc3, 0xa9), 'n'))).toBe('é');
    }
  });
});

const roundTrip = async (note: string) =>
  text(docxToMd(await mdToDocx(new Blob([note]), 'n'), 'n'));

describe('docx round trip', () => {
  it.each([
    ['blank lines in code', '```\n\na\n\n\nb\n```'],
    ['adjacent code blocks', '```\na\n```\n\n```\nb\n```'],
    ['a list from 7', '7. a\n8. b'],
    ['numbers after a second paragraph', '1. x\n\nmore\n\n2. y'],
    ['tasks', '- [ ] open\n- [x] done'],
    ['a rule', 'a\n\n---\n\nb'],
  ])('keeps %s', async (_, note) => {
    expect(await roundTrip(note)).toBe(note);
  });

  it('keeps an item numbered after its second paragraph', async () => {
    expect(await roundTrip('1. x\n\n   more\n\n2. y')).toBe('1. x\n\nmore\n\n2. y');
  });

  it('keeps nine levels of lists', async () => {
    for (const marker of ['-', '1.']) {
      const note = Array.from(
        { length: 9 },
        (_, i) => `${' '.repeat(i * (marker.length + 1))}${marker} level${i + 1}`,
      ).join('\n');
      expect(await roundTrip(note)).toBe(note);
    }
  });

  it('counts a nested list on its own, and the outer one on', async () => {
    const note = '1. a\n   1. b\n   2. c\n2. d\n   1. e';
    expect(await roundTrip(note)).toBe(note);
  });
});
