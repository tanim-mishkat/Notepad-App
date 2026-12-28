import { generateJSON, getSchema, type JSONContent } from '@tiptap/core';
import { marked, type Token } from 'marked';
import { noteExtensions } from './extensions';
import { BREAK_BLOCK, FRAGILE, decode, defuse, lex, prose, readDocument } from './read';
import { writeDocument } from './write';

const schema = getSchema(noteExtensions);

export const parseMarkdown = readDocument;
/** `serializeMarkdown` for a live document, rewriting only the lines that changed. */
export const serializeDocument = writeDocument;
export const serializeMarkdown = (doc: JSONContent): string =>
  writeDocument(schema.nodeFromJSON(doc));

export function htmlToMarkdown(html: string): string {
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  // Their text is code or fallback markup, not part of the document.
  body
    .querySelectorAll('script, style, iframe, noscript, template, object')
    .forEach((element) => element.remove());
  return serializeMarkdown(generateJSON(body.innerHTML, noteExtensions));
}

const INLINE = /^(A|STRONG|EM|DEL|CODE)$/;

// What a reader sees, ignoring differences in spelling: loose and tight lists, and the
// order in which emphasis and links are nested.
function canonical(markdown: string): string {
  const html = marked.parse(markdown, { async: false });
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  body.querySelectorAll('li').forEach((item) => {
    const paragraphs = item.querySelectorAll(':scope > p');
    if (paragraphs.length === 1) paragraphs[0]?.replaceWith(...paragraphs[0].childNodes);
  });

  const out: string[] = [];
  /** The text since the last block tag, in pieces of one set of marks each. */
  let line: [marks: string, text: string][] = [];
  const say = (text: string, marks: string) => {
    const previous = line.at(-1);
    if (previous?.[0] === marks) previous[1] += text;
    else line.push([marks, text]);
  };
  // Blanks next to a block tag do not show, outside `pre`.
  const flush = (pre: boolean) => {
    if (!pre) {
      for (const piece of line) piece[1] = piece[1].replace(/\s+/g, ' ');
      if (line[0]) line[0][1] = line[0][1].trimStart();
      const last = line.at(-1);
      if (last) last[1] = last[1].trimEnd();
    }
    for (const [marks, text] of line) if (text) out.push(`${marks}${JSON.stringify(text)}`);
    line = [];
  };
  const attributes = (element: Element) =>
    [...element.attributes]
      // A line break in alt text shows as a space.
      .map(({ name, value }) => ` ${name}=${JSON.stringify(value.replace(/\s+/g, ' '))}`)
      .join('');

  const walk = (node: Node, marks: string[], pre: boolean) => {
    if (node instanceof Text) return say(node.data, [...new Set(marks)].sort().join());
    const element = node as Element;
    const inline = !pre && INLINE.test(element.tagName);
    const name = `${element.tagName}${attributes(element)}`;
    if (!inline) {
      flush(pre);
      out.push(`<${name}>`);
    }
    const within = inline ? [...marks, name] : marks;
    const code = pre || element.tagName === 'PRE';
    element.childNodes.forEach((child) => walk(child, within, code));
    if (!inline) {
      flush(code);
      out.push('</>');
    }
  };
  walk(body, [], false);
  return out.join('');
}

// Every letter and digit of the source, list numbers and checkboxes aside: the writer
// renumbers lists. It knows nothing of the parser, so it catches what the parser drops.
export function letters(markdown: string): string {
  // Escapes go first, so both sides have the same numbers taken for list numbers.
  const text = markdown
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/\\(?=[^\p{L}\p{N}\s])/gu, '')
    // A link that only repeats its address is the same as the address alone.
    .replace(/\[([^[\]\n]+)\]\(<?(?:https?:\/\/|mailto:)?\1>?\)/g, '$1')
    // The dot keeps a number after a checkbox from looking like a list number.
    .replace(/^[ \t>]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)*\[[ xX]\](?=\s|$)/gm, '\u00b7')
    .replace(/^([ \t>]*(?:[-+*][ \t]+)*)\d{1,9}(?=[.)](?:\s|$))/gm, '$1');
  return (decode(text).match(/[\p{L}\p{N}]/gu) ?? []).join('');
}

const FRONT_MATTER = /^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;

/** False when rich editing would drop or change something in this note. */
export function isLossless(markdown: string): boolean {
  if (FRONT_MATTER.test(markdown) || defuse(markdown) !== markdown) return false;
  try {
    const tokens = lex(markdown);
    // Link definitions render as nothing, so comparing output cannot catch their loss.
    if (Object.keys(tokens.links).length > 0 || FRAGILE.test(prose(tokens))) return false;
    // Rendering drops or moves stray tags, and both sides alike.
    let html = false;
    marked.walkTokens(tokens, (token: Token) => {
      html ||= token.type === 'html' && !BREAK_BLOCK.test(token.raw);
    });
    if (html) return false;

    const doc = schema.nodeFromJSON(parseMarkdown(markdown));
    // Throws if the editor could not hold this document as it is.
    doc.check();
    const written = writeDocument(doc);
    return letters(markdown) === letters(written) && canonical(markdown) === canonical(written);
  } catch {
    return false;
  }
}
