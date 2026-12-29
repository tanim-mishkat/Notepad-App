import { describe, expect, it, vi } from 'vitest';
import mdToDocx from './mdToDocx';
import { convert, targetsFor } from './registry';

vi.mock('./lineRender', () => ({ createLineDrawer: async () => () => [] }));

const document = async () =>
  new File(
    [await mdToDocx(new Blob(['# Title\n\nSome **bold** text.\n\n- one\n- two\n']), 'Doc')],
    'Doc.docx',
  );

describe('Word documents', () => {
  it('offers PDF, Markdown, web page and text', () => {
    expect(targetsFor('docx')).toEqual(['pdf', 'md', 'html', 'txt']);
  });

  it('becomes a web page', async () => {
    const out = await convert(await document(), 'html');
    expect([out.name, out.type]).toEqual(['Doc.html', 'text/html']);
    const html = await out.text();
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('Title</h1>');
  });

  it('becomes plain text', async () => {
    const out = await convert(await document(), 'txt');
    expect([out.name, out.type]).toEqual(['Doc.txt', 'text/plain']);
    const text = await out.text();
    expect(text).toContain('Some bold text.');
    expect(text).not.toContain('**');
  });

  it('becomes a PDF', async () => {
    const out = await convert(await document(), 'pdf');
    expect([out.name, out.type]).toEqual(['Doc.pdf', 'application/pdf']);
    const pdf = Buffer.from(await out.arrayBuffer()).toString('latin1');
    expect(pdf.startsWith('%PDF-')).toBe(true);
    expect(pdf).toContain('(Doc)');
  });

  it('says in words that a damaged one cannot be read', async () => {
    const whole = await (await document()).arrayBuffer();
    for (const part of [whole.slice(0, whole.byteLength / 2), new TextEncoder().encode('no')]) {
      await expect(convert(new File([part], 'Doc.docx'), 'md')).rejects.toMatchObject({
        name: 'ConvertError',
        message: expect.stringContaining('Could not read this Word document'),
      });
    }
  });
});
