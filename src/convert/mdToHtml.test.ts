import { describe, expect, it } from 'vitest';
import { EDGE_CASES, FIXTURE } from './fixture';
import mdToHtml from './mdToHtml';

const run = async (markdown: string, name = 'note') => {
  const blob = await mdToHtml(new Blob([markdown]), name);
  expect(blob.type).toBe('text/html');
  return blob.text();
};
const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');

/** Anything in the document that could run code or embed another page. */
function unsafe(html: string): string[] {
  const doc = parse(html);
  const found = [...doc.body.querySelectorAll('script, iframe, object, embed, style, form, svg')];
  const attributes = [...doc.querySelectorAll('*')].flatMap((element) =>
    [...element.attributes].filter(
      ({ name, value }) =>
        name.startsWith('on') || /^\s*(javascript:|vbscript:|data:text)/i.test(value),
    ),
  );
  return [...found.map((element) => element.tagName), ...attributes.map((a) => a.name)];
}

describe('md to html', () => {
  it('writes one standalone document with the elements of the note', async () => {
    const html = await run(FIXTURE, 'My <note> & more');
    const doc = parse(html);
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(doc.querySelector('meta[charset="utf-8"]')).toBeTruthy();
    expect(doc.title).toBe('My <note> & more');
    expect(doc.querySelectorAll('html, head, body')).toHaveLength(3);
    expect(doc.head.querySelector('style')?.textContent).toContain('@media print');
    for (const selector of [
      'h1',
      'h6',
      'strong',
      'em',
      'del',
      'p > code',
      'br',
      'blockquote blockquote',
      'ul ul ul ul',
      'ol[start="3"]',
      'input[type="checkbox"][checked]',
      'table th',
      'pre > code.language-js',
      'hr',
      'img[src="https://example.com/cat.png"][alt="a cat"]',
      'a[href="https://example.com/a_(b)"]',
    ]) {
      expect(doc.querySelector(selector), selector).toBeTruthy();
    }
    expect(doc.querySelector('pre')?.textContent).toContain("'**not bold**'; // </script>");
    expect(unsafe(html)).toEqual([]);
  });

  it.each([
    '<script>alert(1)</script>',
    '<SCRIPT SRC=//evil.example/x.js></SCRIPT>',
    'a <script><img src=x onerror=alert(1)//</script> b',
    'text <script>\n<img src=x onerror=alert(1)></script>',
    'x <pre><a href="javascript:alert(1)">y</a></pre>',
    '<img src="x" onerror="alert(1)">',
    'hi <span onclick="alert(1)">there</span>',
    '<iframe src="https://evil.example"></iframe>',
    '<object data="x"></object><embed src="x">',
    '<style>body{display:none}</style>',
    '<svg onload=alert(1)>',
    '[a](javascript:alert(1))',
    '[a](JavaScript:alert(1))',
    '[a](<java\tscript:alert(1)>)',
    '[a](&#106;avascript:alert(1))',
    '[a](&#x6A;avascript&#58;alert(1))',
    '[a](javascript&colon;alert(1))',
    '[a](vbscript:x)',
    '[a](data:text/html;base64,PHNjcmlwdD4=)',
    '![a](javascript:alert(1))',
    '![a" onerror="alert(1)](x.png)',
    '[a](x.html "t\\" onmouseover=\\"alert(1)")',
    '<http://a.example/"onmouseover="alert(1)>',
    '[a]: javascript:alert(1)\n\n[a]',
    '``` "><script>\nx\n```',
    '| <img src=x onerror=alert(1)> |\n|---|\n| <script>x</script> |',
  ])('neutralises %j', async (markdown) => {
    expect(unsafe(await run(markdown))).toEqual([]);
  });

  it('shows raw HTML as text and keeps safe links', async () => {
    const doc = parse(await run('<b>bold?</b> [m](mailto:a@b.c) [r](other.md) [q](/?a=1&amp;b=2)'));
    expect(doc.querySelector('b')).toBeNull();
    expect(doc.body.textContent).toContain('<b>bold?</b>');
    expect([...doc.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
      'mailto:a@b.c',
      'other.md',
      '/?a=1&b=2',
    ]);
  });

  it.each(Object.entries(EDGE_CASES))('handles %s', async (_, markdown) => {
    expect(await run(markdown)).toContain('</html>');
  });
});

describe('line breaks, tasks and names', () => {
  const html = async (markdown: string, name = 'n') =>
    (await mdToHtml(new Blob([markdown]), name)).text();

  it('keeps a line break in a table cell, and only that tag', async () => {
    const out = await html('| x<br>y<br/>z<BR />w<br onload=x> |\n|---|');
    expect(out).toContain('x<br>y<br>z<br>w&lt;br onload=x&gt;');
  });

  it('shows an empty task as a box', async () => {
    const out = await html('- [ ]\n- [x]');
    expect(out).not.toContain('[');
    expect(out.match(/type="checkbox"/g)).toHaveLength(2);
    expect(out.match(/checked/g)).toHaveLength(1);
  });

  it('keeps tel: links', async () => {
    expect(await html('[call](tel:123)')).toContain('href="tel:123"');
  });

  it('escapes the file name in the title', async () => {
    expect(await html('x', '</title><script>&"')).toContain(
      '<title>&lt;/title&gt;&lt;script&gt;&amp;&quot;</title>',
    );
  });
});
