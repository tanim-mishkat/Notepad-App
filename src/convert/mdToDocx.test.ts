// @vitest-environment node
import mammoth from 'mammoth';
import { describe, expect, it } from 'vitest';
import { EDGE_CASES, FIXTURE } from './fixture';
import mdToDocx from './mdToDocx';

const build = async (markdown: string, name = 'note') =>
  Buffer.from(await (await mdToDocx(new Blob([markdown]), name)).arrayBuffer());

const readBack = async (markdown: string) =>
  (await mammoth.convertToHtml({ buffer: await build(markdown) })).value;

describe('md to docx', () => {
  it('writes a Word file', async () => {
    const blob = await mdToDocx(new Blob(['hi']), 'My note');
    expect(blob.type).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    expect((await blob.text()).startsWith('PK')).toBe(true);
  });

  it('keeps the structure of the note', async () => {
    const html = await readBack(FIXTURE);
    expect(html).toContain('<h1>Title</h1>');
    expect(html).toContain('<h2>Second</h2>');
    expect(html).toContain('<h6>Sixth</h6>');
    expect(html).toContain('<strong>bold</strong> <em>italic</em> <s>struck</s>');
    expect(html).toContain('<a href="https://example.com/a_(b)">a link</a>');
    expect(html).toContain('Hard<br />break, soft break');
    expect(html).toContain('<a href="https://example.com/cat.png">a cat</a>');
    expect(html).toContain('<ul><li>one</li><li>two<ul><li>three<ul><li>four<ul><li>five</li>');
    expect(html).toContain('<ol><li>third</li><li>fourth</li></ol>');
    expect(html).toContain('<p>☐ open task</p><p>☑ done task</p>');
    expect(html).toContain('<th><p><strong>Name</strong></p></th>');
    expect(html).toContain('<td><p><strong>Tea</strong></p></td>');
    expect(html).toContain('<a href="http://example.org">site</a>');
    expect(html).toContain("const a = '**not bold**'; // &lt;/script&gt;");
    expect(html).toContain('Hello مرحبا שלום');
    expect(html).toContain('🎉');
  });

  it('numbers each ordered list on its own, from its start', async () => {
    const zip = await build('1. a\n2. b\n\ntext\n\n7. c');
    const html = (await mammoth.convertToHtml({ buffer: zip })).value;
    expect(html).toBe('<ol><li>a</li><li>b</li></ol><p>text</p><ol><li>c</li></ol>');
    const numbering = await readEntry(zip, 'word/numbering.xml');
    expect(numbering).toContain('<w:start w:val="7"/>');
  });

  it('sets the title, repeats the table header and marks right-to-left text', async () => {
    const zip = await build('| a |\n|---|\n| b |\n\nשלום', 'Report & more');
    expect(await readEntry(zip, 'docProps/core.xml')).toContain('Report &amp; more');
    const body = await readEntry(zip, 'word/document.xml');
    expect(body).toContain('<w:tblHeader/>');
    expect(body).toContain('<w:bidi/>');
    expect(body).toContain('<w:rtl/>');
  });

  it('links only to addresses that work outside the app', async () => {
    const html = await readBack('[a](javascript:alert(1)) [b](other.md) [c](mailto:c@d.e)');
    expect(html).toBe('<p>a b <a href="mailto:c@d.e">c</a></p>');
  });

  it.each(Object.entries(EDGE_CASES))('handles %s', async (_, markdown) => {
    await expect(readBack(markdown)).resolves.toBeTypeOf('string');
  });
});

async function readEntry(zip: Buffer, path: string): Promise<string> {
  // mammoth brings jszip along; a docx is a zip.
  const { openArrayBuffer } = (await import('mammoth/lib/zipfile.js' as string)) as {
    openArrayBuffer(data: Buffer): Promise<{ read(path: string, as: string): Promise<string> }>;
  };
  return (await openArrayBuffer(zip)).read(path, 'utf-8');
}
