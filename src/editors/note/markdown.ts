import { generateJSON, getSchema, type JSONContent } from '@tiptap/core';
import type { Token, Tokens } from 'marked';
import { noteExtensions } from './extensions';
import {
  BREAK_BLOCK,
  FRAGILE,
  completeTask,
  countsUp,
  decode,
  defuse,
  hold,
  lex,
  prose,
  readDocument,
  release,
  spec,
  tableRows,
} from './read';
import { writeDocument } from './write';

const schema = getSchema(noteExtensions);

export const serializeMarkdown = (doc: JSONContent): string =>
  writeDocument(schema.nodeFromJSON(doc));

export function htmlToMarkdown(html: string): string {
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  // Their text is code or fallback markup, not part of the document.
  body
    .querySelectorAll('script, style, iframe, noscript, template, object')
    .forEach((element) => element.remove());
  // An empty table would come out as a row of pipes.
  body.querySelectorAll('table').forEach((table) => {
    if (!table.textContent?.trim() && !table.querySelector('img')) table.remove();
  });
  // `<li value>` and `<ol reversed>` are not kept: a Markdown list counts up from its start.
  return serializeMarkdown(generateJSON(body.innerHTML, noteExtensions));
}

/** Whether the rich view can be built from this text at all. */
export function canOpen(markdown: string): boolean {
  try {
    schema.nodeFromJSON(readDocument(markdown)).check();
    return true;
  } catch {
    return false;
  }
}

const INLINE = /^(A|STRONG|EM|DEL|CODE)$/;

// What a reader sees, ignoring differences in spelling: loose and tight lists, and the
// order in which emphasis and links are nested.
function canonical(markdown: string): string {
  const [source, held] = hold(markdown);
  const tokens = spec.lexer(source);
  // Not `marked.walkTokens`, which takes quadratic time on a long note.
  for (const [token] of walkTokens(tokens)) {
    if (token.type === 'list') (token as Tokens.List).items.forEach(completeTask);
  }
  const html = release(spec.parser(tokens), held);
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

// `1. 1. 1.` is counted up by the writer on purpose; no other number may change.
function countUp(markdown: string): string {
  const lists = new Map<string, { first: string; next: number }>();
  return markdown
    .split('\n')
    .map((line) => {
      const item = /^((?:[ \t>]|[-+*][ \t])*)(\d{1,9})([.)])(?=\s|$)/.exec(line);
      if (!item) {
        // Text at the margin ends whatever lists were open.
        if (/^[^\s>]/.test(line.replace(/^(?: {0,3}>)+ ?/, ''))) lists.clear();
        return line;
      }
      const [marker, prefix, number, dot] = item;
      const list = lists.get(prefix! + dot);
      if (list?.first !== number) {
        lists.set(prefix! + dot, { first: number!, next: Number(number) + 1 });
        return line;
      }
      return `${prefix}${list.next++}${dot}${line.slice(marker.length)}`;
    })
    .join('\n');
}

/**
 * Every character that is not a blank or ASCII punctuation, checkboxes aside. It knows
 * nothing of the parser, so it catches what the parser drops.
 */
export function contentOf(markdown: string): string {
  const text = markdown
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/\\(?=[!-/:-@[-`{-~])/g, '')
    // A link that only repeats its address is the same as the address alone.
    .replace(/\[([^[\]\n]+)\]\(<?(?:https?:\/\/|mailto:)?\1>?\)/g, '$1')
    .replace(/^((?:[ \t>]|(?:[-+*]|\d{1,9}[.)])[ \t])*)\[[ xX]\](?=\s|$)/gm, '$1');
  return (decode(countUp(text)).match(/[^\s!-/:-@[-`{-~]/gu) ?? []).join('');
}

const escapes = (markdown: string): string[] => markdown.match(/\\[!-/:-@[-`{-~]/g) ?? [];

/** Every one of `wanted` is in `found`, in the same order. */
function inOrder(wanted: string[], found: string[]): boolean {
  let next = 0;
  for (const item of found) if (item === wanted[next]) next++;
  return next === wanted.length;
}

/** Every token, and whether it is a block rather than part of a line. */
function* walkTokens(tokens: Token[], block = true): Generator<[Token, boolean]> {
  for (const token of tokens) {
    yield [token, block];
    if (token.type === 'list') {
      for (const item of (token as Tokens.List).items) yield* walkTokens(item.tokens);
    } else if (token.type === 'table') {
      const { header, rows } = token as Tokens.Table;
      for (const cell of [header, ...rows].flat()) yield* walkTokens(cell.tokens, false);
    } else if ('tokens' in token && token.tokens) {
      yield* walkTokens(token.tokens, token.type === 'blockquote');
    }
  }
}

function inspect(token: Token, block: boolean): string | undefined {
  // Rendering drops or moves stray tags, and both sides alike.
  if (token.type === 'html') return BREAK_BLOCK.test(token.raw) ? undefined : 'html';
  // Blanks that begin a line of a paragraph are layout, which only the source view shows.
  if (block && (token.type === 'paragraph' || token.type === 'text')) {
    if (/^[ \t]+\S|\n[ \t]+\S/.test(token.raw)) return 'indentation';
  }
  if (token.type === 'heading' && /\n[ \t]+\S/.test(token.raw)) return 'indentation';
  if (token.type === 'list' && token.ordered && !countsUp(token as Tokens.List)) {
    return 'list numbers';
  }
  if (token.type === 'table') {
    const columns = (token as Tokens.Table).header.length;
    if (tableRows(token as Tokens.Table).some((cells) => cells.length > columns)) {
      return 'table cells';
    }
  }
  return undefined;
}

const FRONT_MATTER = /^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;

/** What rich editing would drop or change in this note, if anything. */
export function whyNot(markdown: string): string | undefined {
  if (FRONT_MATTER.test(markdown)) return 'front matter';
  if (defuse(markdown) !== markdown) return 'too many delimiters';
  try {
    // Checked as the reader sees it: a separator would hide a table from `marked`.
    const [source] = hold(markdown);
    // Link definitions render as nothing, so comparing output cannot catch their loss.
    if (Object.keys(spec.lexer(source).links).length > 0) return 'link definition';
    const tokens = lex(source);
    if (FRAGILE.test(prose(tokens))) return 'fragile syntax';
    for (const [token, block] of walkTokens(tokens)) {
      const found = inspect(token, block);
      if (found) return found;
    }

    const doc = schema.nodeFromJSON(readDocument(markdown));
    // Throws if the editor could not hold this document as it is.
    doc.check();
    const written = writeDocument(doc);
    // A backslash that goes unused, as in LaTeX, would be gone after the first edit.
    if (!inOrder(escapes(markdown), escapes(written))) return 'escapes';
    if (contentOf(markdown) !== contentOf(written)) return 'lost characters';
    if (canonical(markdown) !== canonical(written)) return 'formatting';
    return undefined;
  } catch {
    return 'unreadable';
  }
}

export const isLossless = (markdown: string): boolean => whyNot(markdown) === undefined;
