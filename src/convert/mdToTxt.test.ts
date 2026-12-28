// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { EDGE_CASES, FIXTURE } from './fixture';
import mdToTxt from './mdToTxt';

const run = async (markdown: string) => (await mdToTxt(new Blob([markdown]), 'note')).text();

describe('md to txt', () => {
  it('writes the fixture as readable text', async () => {
    expect(await run(FIXTURE)).toBe(
      [
        'Title',
        'Second',
        'Sixth',
        'Plain bold italic struck inline() and a link (https://example.com/a_(b)).',
        'Hard\nbreak, soft break, https://auto.example and a cat (https://example.com/cat.png).',
        '  Quoted text\n\n    Nested quote',
        '• one\n• two\n  • three\n    • four\n      • five',
        '3. third\n4. fourth',
        '☐ open task\n☑ done task',
        'Name\tQty\t\nTea\t2\t\n\tx\tsite (http://example.org)',
        "const a = '**not bold**'; // </script>\n    indented();",
        '----------',
        'Emoji 🎉 and mixed: Hello مرحبا שלום.\n',
      ].join('\n\n'),
    );
  });

  it('keeps entities, mail links and raw HTML readable', async () => {
    expect(await run('a &amp; b &lt;c&gt; \\* <me@x.com> <b>x</b><br>y')).toBe(
      'a & b <c> * me@x.com <b>x</b>\ny\n',
    );
  });

  it('separates paragraphs inside a list item and keeps empty tasks', async () => {
    expect(await run('1. one\n\n   two\n\n- [ ] \n')).toBe('1. one\n\n   two\n\n☐\u0020\n');
  });

  it.each(Object.entries(EDGE_CASES))('handles %s', async (_, markdown) => {
    await expect(run(markdown)).resolves.toBeTypeOf('string');
  });

  it('gives an empty file for an empty note', async () => {
    expect(await run('  \n ')).toBe('');
  });

  it('reads a UTF-16 note', async () => {
    const bytes = new Uint8Array([0xff, 0xfe, ...[...'# Hi'].flatMap((c) => [c.charCodeAt(0), 0])]);
    expect(await (await mdToTxt(new Blob([bytes]), 'n')).text()).toBe('Hi\n');
  });
});
