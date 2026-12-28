import { generateHTML, generateJSON, getSchema, type JSONContent } from '@tiptap/core';
import { MarkdownManager } from '@tiptap/markdown';
import { marked } from 'marked';
import { AMP, GT, LOW, LT, noteExtensions, restoreText } from './extensions';

const manager = new MarkdownManager({ extensions: noteExtensions });
const schema = getSchema(noteExtensions);

// Throws if the editor could not hold this document as it is.
const checkFits = (doc: JSONContent) => schema.nodeFromJSON(doc).check();

function protect(node: JSONContent): JSONContent {
  if (node.type === 'codeBlock') return node;
  if (node.type === 'text') {
    if (node.marks?.some((mark) => mark.type === 'code')) return node;
    const text = (node.text ?? '')
      .replaceAll('&', AMP)
      .replaceAll('<', LT)
      .replaceAll('>', GT)
      .replace(/([\p{L}\p{N}])_(?=[\p{L}\p{N}])/gu, `$1${LOW}`);
    return { ...node, text };
  }
  return node.content ? { ...node, content: node.content.map(protect) } : node;
}

export function parseMarkdown(markdown: string): JSONContent {
  const doc = manager.parse(markdown);
  return doc.content?.length ? doc : { type: 'doc', content: [{ type: 'paragraph' }] };
}

export const serializeMarkdown = (doc: JSONContent): string =>
  restoreText(manager.serialize(protect(doc))).replace(/^\n+|\n+$/g, '');

export const normalizeMarkdown = (markdown: string): string =>
  serializeMarkdown(parseMarkdown(markdown));

export function htmlToMarkdown(html: string): string {
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  // Their text is code or fallback markup, not part of the document.
  body
    .querySelectorAll('script, style, iframe, noscript, template, object')
    .forEach((element) => element.remove());
  return serializeMarkdown(generateJSON(body.innerHTML, noteExtensions));
}

export const markdownToHtml = (markdown: string): string =>
  generateHTML(parseMarkdown(markdown), noteExtensions);

const BLOCK_EDGES =
  /\s*(<\/?(?:p|ul|ol|li|h[1-6]|blockquote|pre|table|thead|tbody|tr|th|td|hr|br)\b[^>]*>)\s*/g;

const render = (markdown: string) =>
  new DOMParser().parseFromString(marked.parse(markdown, { async: false }), 'text/html').body;

// What a reader sees, ignoring differences in spelling such as loose and tight lists.
function canonical(body: HTMLElement): string {
  body.querySelectorAll('li').forEach((item) => {
    const paragraphs = item.querySelectorAll(':scope > p');
    if (paragraphs.length === 1) paragraphs[0]?.replaceWith(...paragraphs[0].childNodes);
  });
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const text = walker.currentNode as Text;
    if (!text.parentElement?.closest('pre')) text.data = text.data.replace(/\s+/g, ' ');
  }
  return body.innerHTML.replace(BLOCK_EDGES, '$1');
}

// Reads the same after escaping, but no longer works elsewhere: footnotes, maths,
// wiki links and callouts.
const FRAGILE = /\[\^[^\]\s]+\]|\$\$|\$[^$\n]*[\\_^{][^$\n]*\$|\[\[[^\]\n]+\]\]|\[![a-z]+\]/i;

// False when rich editing would drop or change something in this note.
export function isLossless(markdown: string): boolean {
  if (/^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.test(markdown))
    return false;
  // Link definitions render as nothing, so comparing output cannot catch their loss.
  if (Object.keys(marked.lexer(markdown).links).length > 0) return false;

  const original = render(markdown);
  const prose = original.cloneNode(true) as HTMLElement;
  prose.querySelectorAll('pre, code').forEach((code) => code.remove());
  if (FRAGILE.test(prose.textContent ?? '')) return false;

  try {
    const doc = parseMarkdown(markdown);
    checkFits(doc);
    return canonical(original) === canonical(render(serializeMarkdown(doc)));
  } catch {
    return false;
  }
}
