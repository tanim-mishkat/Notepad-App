import { Blob as NodeBlob } from 'node:buffer';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { docx, hostile, p, part, picture, PNG, rel, relationships, TRAP } from './docx.fixture';
import { DocError } from './errors';
import { attach, drawDoc, readDoc, type Drawn } from './render';

const made: Blob[] = [];
beforeAll(() => {
  // jsdom's Blob cannot be read; Node's can.
  vi.stubGlobal('Blob', NodeBlob);
  URL.createObjectURL = (blob: Blob) => `blob:test/${made.push(blob)}`;
  URL.revokeObjectURL = vi.fn();
});
afterAll(() => vi.unstubAllGlobals());

const frame = () => document.implementation.createHTMLDocument('');

async function draw(blob: Blob) {
  const inside = frame();
  const drawn = await drawDoc(await readDoc(blob), inside);
  inside.body.append(...drawn.sheets);
  inside.head.append(...drawn.styles);
  return { inside, drawn };
}

/** Everything in a drawn document that could carry it out of its frame. */
function audit(inside: Document) {
  const all = [...inside.querySelectorAll('*')];
  return {
    tags: [...new Set(all.map((element) => element.localName))].sort(),
    handlers: all.flatMap((element) =>
      [...element.attributes].filter(({ name }) => /^on/i.test(name)).map(({ name }) => name),
    ),
    addresses: all.flatMap((element) =>
      ['href', 'src', 'srcdoc', 'action', 'formaction', 'data', 'xlink:href', 'poster', 'srcset']
        .map((name) => element.getAttribute(name))
        .filter((value): value is string => value !== null)
        .filter((value) => !/^(blob:|data:image\/gif;base64,)/.test(value)),
    ),
    css: [...inside.querySelectorAll('style')].map((style) => style.textContent ?? '').join('\n'),
    inline: all.map((element) => element.getAttribute('style') ?? '').join('\n'),
  };
}

const NEVER = ['script', 'iframe', 'object', 'embed', 'link', 'meta', 'base', 'form', 'input'];

describe('a hostile document', () => {
  let inside: Document;
  let drawn: Drawn;
  beforeAll(async () => ({ inside, drawn } = await draw(await docx(hostile()))));

  it('is drawn, its markup as the text it is', () => {
    expect(inside.body.textContent).toContain(
      'Before <script>parent.pwned=1</script> <img src=x onerror=parent.pwned=1> after',
    );
    expect(inside.body.textContent).toContain('Styled');
  });

  it('is made only of elements that do nothing', () => {
    const { tags, handlers } = audit(inside);
    expect(tags.filter((tag) => NEVER.includes(tag))).toEqual([]);
    expect(handlers).toEqual([]);
  });

  it('holds no address but pictures out of the file itself', () => {
    expect(audit(inside).addresses).toEqual([]);
    // A picture that lies elsewhere, or nowhere, was never given the word "null" to fetch.
    for (const image of inside.querySelectorAll('img')) {
      expect(image.getAttribute('src') ?? '').toMatch(/^(data:image\/gif;base64,|$)/);
    }
  });

  it('shows nothing of the HTML it carries, nor the fields that send for more', () => {
    expect(inside.body.innerHTML).not.toContain('chunk');
    expect(inside.body.innerHTML).not.toContain(TRAP);
  });

  it('sends for nothing from its styles', () => {
    const { css, inline } = audit(inside);
    expect(css).not.toMatch(/@import/i);
    expect(css).not.toContain(TRAP);
    expect(css).not.toMatch(/url\(\s*['"]?(?!blob:|data:)/i);
    expect(inline).not.toMatch(/url\(\s*['"]?(?!blob:|data:)/i);
  });

  it('follows the web and mail, and places of its own; nothing else', () => {
    const led = [...inside.querySelectorAll('a')].map((anchor) => [
      anchor.textContent,
      drawn.links.get(anchor) ?? null,
    ]);
    expect(Object.fromEntries(led)).toEqual({
      rIdJs: null,
      rIdData: null,
      rIdVb: null,
      rIdFile: null,
      rIdTel: null,
      rIdWeb: { type: 'url', href: 'https://example.com/page?q=1' },
      rIdMail: { type: 'url', href: 'mailto:someone@example.com' },
      rIdBadMail: { type: 'url', href: 'mailto:100%@example.com' },
      inside: { type: 'bookmark', name: 'place' },
    });
    expect(inside.getElementById('place')).not.toBeNull();
    // Reached by the keyboard, and named for where it leads.
    const web = [...inside.querySelectorAll('a')].find((a) => a.textContent === 'rIdWeb')!;
    expect(web.getAttribute('role')).toBe('link');
    expect(web.tabIndex).toBe(0);
    expect(web.title).toBe('example.com');
  });

  it('reads its own pictures only when asked, by what they are and not what they are called', async () => {
    expect(drawn.pictures.length).toBeGreaterThanOrEqual(3);
    const before = made.length;
    await Promise.all(drawn.pictures.map((element) => drawn.show(element)));
    const sources = [...inside.querySelectorAll('img, image')].map(
      (element) => element.getAttribute('src') ?? element.getAttribute('href') ?? '',
    );
    expect(sources.filter((source) => source.startsWith('blob:'))).toHaveLength(2);
    expect(
      made
        .slice(before)
        .map((blob) => blob.type)
        .sort(),
    ).toEqual(['image/png', 'image/svg+xml']);
    expect(audit(inside).addresses).toEqual([]);
  });

  it('keeps its names to its own frame', () => {
    expect(inside.getElementById('stage')?.localName).toBe('span');
    expect(document.getElementById('stage')).toBeNull();
    expect(document.getElementById('root')).toBeNull();
  });

  it('lets go of what it read', () => {
    drawn.close();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(expect.stringMatching(/^blob:/));
  });
});

describe('what a document may be', () => {
  it('is a plain one', async () => {
    const { drawn, inside } = await draw(await docx({ body: p('Hello') + p('World') }));
    expect(drawn.empty).toBe(false);
    expect(drawn.sheets).toHaveLength(1);
    expect(drawn.sheets[0]!.style.width).toBe('595.3pt');
    expect([...inside.querySelectorAll('p')].map((one) => one.textContent)).toEqual([
      'Hello',
      'World',
    ]);
  });

  it('is empty', async () => {
    expect((await draw(await docx())).drawn.empty).toBe(true);
    expect((await draw(await docx({ body: p('  ') }))).drawn.empty).toBe(true);
  });

  it('is not empty for holding only a picture', async () => {
    const blob = await docx({
      body: picture('rId5'),
      rels: rel('rId5', 'image', 'media/dot.png'),
      files: { 'word/media/dot.png': PNG },
    });
    expect((await draw(blob)).drawn.empty).toBe(false);
  });

  it('gives every font a fallback of its kind that any device has', async () => {
    const run = (font: string) =>
      `<w:p><w:r><w:rPr><w:rFonts w:ascii="${font}"/></w:rPr><w:t>${font}</w:t></w:r></w:p>`;
    const { inside } = await draw(
      await docx({ body: run('Garamond Premier') + run('Consolas') + run('Aptos') }),
    );
    const families = [...inside.querySelectorAll('span')]
      .map((span) => span.style.fontFamily)
      .filter(Boolean);
    expect(families).toEqual([
      expect.stringMatching(/Garamond Premier.*, serif$/),
      expect.stringMatching(/Consolas.*, monospace$/),
      expect.stringMatching(/Aptos.*, sans-serif$/),
    ]);
  });

  it('is told apart from a zip of Office that is no text document', async () => {
    const sheet = await docx({
      files: { '_rels/.rels': relationships(rel('rId1', 'officeDocument', 'xl/workbook.xml')) },
    });
    await expect(readDoc(sheet)).rejects.toMatchObject({ name: 'DocError', code: 'format' });
  });

  it.each([
    ['no XML at all', 'not xml'],
    ['XML cut short', part('document', '<w:body><w:p><w:r><w:t>cut').slice(0, -20)],
    ['another root', '<?xml version="1.0"?><html><body/></html>'],
    [
      'a body of nonsense',
      part(
        'document',
        '<w:body><w:tbl><w:tr><w:p/></w:tr><w:tc/></w:tbl><w:sectPr><w:pgSz w:w="x"/></w:sectPr></w:body>',
      ),
    ],
  ])('throws nothing but its own error for %s', async (_case, xml) => {
    const blob = await docx({ files: { 'word/document.xml': xml } });
    const result = await readDoc(blob).then(
      (model) => drawDoc(model, frame()),
      (error: unknown) => error,
    );
    if (result instanceof Error) expect(result).toBeInstanceOf(DocError);
  });
});

describe('putting a document on the stage', () => {
  const body = Array.from({ length: 700 }, (_, i) => p(`Paragraph ${i}`)).join('');

  it('comes a stretch at a time and ends as it was drawn', async () => {
    const { drawn } = await draw(await docx({ body }));
    const whole = drawn.sheets[0]!.outerHTML;
    const stage = frame().body;
    let first = 0;
    const done = attach(
      stage,
      drawn.sheets,
      new AbortController().signal,
      () => (first ||= stage.querySelectorAll('p').length),
    );
    await expect(done).resolves.toBe(true);
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(100);
    expect(stage.innerHTML).toBe(whole);
  });

  it('stops when the screen is left', async () => {
    const { drawn } = await draw(await docx({ body }));
    const stage = frame().body;
    const controller = new AbortController();
    const done = attach(stage, drawn.sheets, controller.signal, () => controller.abort());
    await expect(done).resolves.toBe(false);
    expect(stage.querySelectorAll('p').length).toBeLessThan(700);
  });
});
