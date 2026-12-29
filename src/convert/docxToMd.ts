import mammoth from 'mammoth';
import { openArrayBuffer } from 'mammoth/lib/zipfile.js';
import { markdownFromHtml } from './fromHtml';
import type { Convert } from './registry';
import { ConvertError } from './shared';

// Reads back what `mdToDocx` writes. Lost on the way: a picture (its description stays), a
// code block's language, the quote around a code block, the nesting of bulleted tasks, and a
// list item's further paragraphs, which follow the list instead of staying inside it.
const STYLE_MAP = [
  "p[style-name='Code'] => pre:separator('\\n')",
  "p[style-name='Quote'] => blockquote > p:fresh",
  "r[style-name='Code Char'] => code",
  // mammoth's own map stops at the fifth level.
  ...[6, 7, 8, 9].flatMap((level) => {
    const outer = 'ul|ol > li > '.repeat(level - 1);
    return [
      `p:unordered-list(${level}) => ${outer}ul > li:fresh`,
      `p:ordered-list(${level}) => ${outer}ol > li:fresh`,
    ];
  }),
];

// Private-use characters that carry through mammoth what it would otherwise forget.
const BLANK = '\ue100';
const NUMBER = '\ue101';
const RULE = '\ue102';

const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const all = (node: Element | Document, name: string) =>
  Array.from(node.getElementsByTagNameNS(WORD, name));
const child = (node: Element | undefined, name: string) =>
  Array.from(node?.children ?? []).find((c) => c.namespaceURI === WORD && c.localName === name);
const value = (node: Element | undefined, name: string) =>
  child(node, name)?.getAttributeNS(WORD, 'val') ?? undefined;
const parseXml = (xml: string) => new DOMParser().parseFromString(xml, 'application/xml');

const isCode = (p: Element | undefined) =>
  p?.localName === 'p' && value(child(p, 'pPr'), 'pStyle') === 'Code';
const isEmpty = (p: Element) =>
  ['t', 'br', 'tab', 'drawing', 'sym'].every((name) => !all(p, name).length);

/** Marks blank code lines, gaps between code blocks, rules and numbered paragraphs. */
function mark(document: Document) {
  for (const p of all(document, 'p')) {
    const properties = child(p, 'pPr');
    const add = (text: string) => {
      const run = document.createElementNS(WORD, 'w:r');
      const content = run.appendChild(document.createElementNS(WORD, 'w:t'));
      content.textContent = text;
      p.insertBefore(run, properties?.nextSibling ?? p.firstChild);
    };
    const numbering = child(properties, 'numPr');
    const id = value(numbering, 'numId');
    if (id && id !== '0') add(`${NUMBER}${id},${value(numbering, 'ilvl') ?? 0}${NUMBER}`);
    else if (isEmpty(p)) {
      const between =
        isCode(p.previousElementSibling ?? undefined) && isCode(p.nextElementSibling ?? undefined);
      if (child(child(properties, 'pBdr'), 'bottom')) add(RULE);
      else if (isCode(p) || between) add(BLANK);
    }
  }
}

/** The next number of a list paragraph, counted the way Word counts. */
function numberer(numbering: Document) {
  const definitions = new Map(
    all(numbering, 'abstractNum').map((a) => [a.getAttributeNS(WORD, 'abstractNumId'), a]),
  );
  const lists = new Map(all(numbering, 'num').map((n) => [n.getAttributeNS(WORD, 'numId'), n]));
  const byLevel = (node: Element | undefined, name: string, level: string) =>
    Array.from(node?.children ?? []).find(
      (c) => c.localName === name && c.getAttributeNS(WORD, 'ilvl') === level,
    );
  const counters = new Map<string, number[]>();
  const restarted = new Set<string>();

  return (id: string, level: string) => {
    const list = lists.get(id);
    const definition = value(list, 'abstractNumId') ?? '';
    const counts = counters.get(definition) ?? [];
    counters.set(definition, counts);
    const depth = Number(level);
    const override = value(byLevel(list, 'lvlOverride', level), 'startOverride');
    const restart = override !== undefined && !restarted.has(`${id},${level}`);
    restarted.add(`${id},${level}`);
    const start = value(byLevel(definitions.get(definition), 'lvl', level), 'start') ?? '1';
    counts[depth] = restart
      ? Number(override)
      : counts[depth] === undefined
        ? Number(start)
        : counts[depth] + 1;
    counts.length = depth + 1;
    return counts[depth];
  };
}

/** The document with its marks added, and the numbering that goes with them. */
async function prepare(buffer: ArrayBuffer) {
  const zip = await openArrayBuffer(buffer);
  const read = async (path: string) =>
    parseXml(zip.exists(path) ? await zip.read(path, 'utf-8') : '<none/>');
  const path = 'word/document.xml';
  if (!zip.exists(path)) return { arrayBuffer: buffer, next: undefined };
  const document = await read(path);
  mark(document);
  zip.write(path, new XMLSerializer().serializeToString(document));
  return {
    arrayBuffer: await zip.toArrayBuffer(),
    next: numberer(await read('word/numbering.xml')),
  };
}

/** Turns the marks back into list numbers, and leading box characters into checkboxes. */
function restore(html: string, next?: (id: string, level: string) => number): string {
  const marked = html
    .replaceAll(`<p>${BLANK}</p>`, '')
    .replaceAll(BLANK, '')
    .replaceAll(`<p>${RULE}</p>`, '<hr>')
    .replaceAll(RULE, '')
    // A parser drops a newline that opens `pre`, but not one that opens `code` in it.
    .replaceAll('<pre>', '<pre><code>')
    .replaceAll('</pre>', '</code></pre>');
  const { body } = new DOMParser().parseFromString(marked, 'text/html');

  const walker = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const numbered = new RegExp(`${NUMBER}(\\d+),(\\d+)${NUMBER}`, 'g');
  while (walker.nextNode()) {
    const text = walker.currentNode as Text;
    text.data = text.data.replace(numbered, (_, id: string, level: string) => {
      const number = next?.(id, level);
      const item = text.parentElement?.closest('li');
      if (number !== undefined && item?.parentElement?.localName === 'ol') {
        if (!item.previousElementSibling) item.parentElement.setAttribute('start', `${number}`);
      }
      return '';
    });
  }

  // `mdToDocx` writes a bulleted task as a paragraph that starts with its box.
  for (const paragraph of body.querySelectorAll('p')) {
    const first = paragraph.firstChild;
    const box = first instanceof Text && /^[☐☑] /.exec(first.data)?.[0];
    if (!first || !box) continue;
    const item = body.ownerDocument.createElement('li');
    const input = item.appendChild(body.ownerDocument.createElement('input'));
    input.type = 'checkbox';
    input.toggleAttribute('checked', box.startsWith('☑'));
    (first as Text).data = (first as Text).data.slice(box.length);
    item.append(...paragraph.childNodes);
    let list = paragraph.previousElementSibling;
    if (!list?.hasAttribute('data-tasks')) {
      list = body.ownerDocument.createElement('ul');
      list.setAttribute('data-tasks', '');
      paragraph.before(list);
    }
    list.append(item);
    paragraph.remove();
  }
  return body.innerHTML;
}

/** The document as HTML, its marks turned back. */
async function htmlOf(buffer: ArrayBuffer): Promise<string> {
  const { arrayBuffer, next } = await prepare(buffer);
  // The browser build reads `arrayBuffer`, the Node build (tests) reads `buffer`.
  const source = { arrayBuffer, buffer: arrayBuffer } as unknown as { arrayBuffer: ArrayBuffer };
  const result = await mammoth.convertToHtml(source, {
    styleMap: STYLE_MAP,
    // Pictures are dropped unread; the sanitizer keeps their alt text.
    convertImage: mammoth.images.imgElement(async () => ({ src: '' })),
  });
  return restore(result.value, next);
}

const docxToMd: Convert = async (input) => {
  const buffer = await input.arrayBuffer();
  const html = await htmlOf(buffer).catch((cause: unknown) => {
    throw new ConvertError(
      'Could not read this Word document. It may be damaged or password-protected',
      { cause },
    );
  });
  return markdownFromHtml(html);
};

export default docxToMd;
