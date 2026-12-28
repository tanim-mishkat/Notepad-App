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
