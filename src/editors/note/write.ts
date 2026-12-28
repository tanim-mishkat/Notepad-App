// Editor documents into Markdown. Each line of text is read back as it is written, and
// spelled more carefully until it says the same thing.
import type { JSONContent } from '@tiptap/core';
import type { Node } from '@tiptap/pm/model';
import { EMPHASIS, isEmphasis, narrowEmphasis, withoutEmphasis } from './emphasis';
import { FRAGILE, prose, pushText, readBlocks, type Mark } from './read';

type Context = 'text' | 'heading' | 'cell';

interface Style {
  bold: string;
  italic: string;
  /** Escape all punctuation, not only what reads as syntax. */
  full: boolean;
  /** How to write a link that is its own address: alone, as `<address>`, or in full. */
  own: 'bare' | 'angle' | 'link';
  /** Close and reopen a link around each piece: `marked` loses some labels holding code. */
  apart?: boolean;
}

const DELIMITERS = [
  { bold: '**', italic: '*' },
  { bold: '**', italic: '_' },
  { bold: '__', italic: '*' },
];
const STYLES: Style[] = [
  ...DELIMITERS.map((delimiters) => ({ ...delimiters, full: false, own: 'bare' as const })),
  { ...DELIMITERS[0]!, full: false, own: 'angle' },
  ...DELIMITERS.map((delimiters) => ({ ...delimiters, full: true, own: 'angle' as const })),
  { ...DELIMITERS[0]!, full: true, own: 'link' },
  ...(['bare', 'angle', 'link'] as const).map((own) => ({
    ...DELIMITERS[0]!,
    full: false,
    own,
    apart: true,
  })),
];

// Which goes outside when two marks run equally far.
const RANK = ['bold', 'italic', 'strike', 'link'];

// `softBreak` is a newline typed into text; `cellBreak` can only be written `<br>`.
const isBreak = (atom?: JSONContent) => !!atom?.type?.endsWith('Break');
const isCode = (atom?: JSONContent) => !!atom?.marks?.some((mark) => mark.type === 'code');
const markKey = (mark: Mark) =>
  mark.type === 'link' ? `link ${mark.attrs?.href} ${mark.attrs?.title ?? ''}` : mark.type;

// The one change a round trip may make: what Markdown cannot hold and nobody can see.

/** Newlines typed into text become breaks of their own. */
function splitLines(content: JSONContent[], context: Context): JSONContent[] {
  const out: JSONContent[] = [];
  for (const atom of content) {
    const parts = atom.text?.split(/(\r\n?|\n)/) ?? [];
    if (atom.type === 'hardBreak') out.push({ type: 'hardBreak' });
    else if (atom.type === 'image') {
      const link = atom.marks?.filter((mark) => mark.type === 'link') ?? [];
      out.push({ ...atom, marks: link });
    } else {
      parts.forEach((part, i) => {
        if (i % 2) out.push({ type: 'softBreak' });
        else if (part) out.push({ ...atom, text: part });
      });
    }
  }
  if (context === 'heading') {
    return out.map((atom) => (isBreak(atom) ? { type: 'text', text: ' ' } : atom));
  }
  return context === 'cell'
    ? out.map((atom) => (isBreak(atom) ? { type: 'cellBreak' } : atom))
    : out;
}

// GFM has no way to write `\|` inside code in a table, so that backslash is plain text.
const cellCode = (atom: JSONContent): JSONContent[] =>
  isCode(atom) && atom.text?.includes('\\|')
    ? atom.text
        .split(/(\\(?=\|))/)
        .filter(Boolean)
        .map((text) => ({
          ...atom,
          text,
          marks: text === '\\' ? atom.marks!.filter((mark) => mark.type !== 'code') : atom.marks,
        }))
    : [atom];

/** Indentation is kept as no-break spaces; blanks at the end of a line are dropped. */
function trimLines(content: JSONContent[]) {
  const trim = (from: number, step: 1 | -1, edit: (text: string) => string) => {
    for (let i = from; content[i]?.text !== undefined && !isCode(content[i]); i += step) {
      const text = edit(content[i]!.text!);
      content[i] = { ...content[i], text };
      if (/[^ \t\u00a0]/.test(text)) break;
    }
  };
  const indent = (text: string) =>
    text.replace(/^[ \t\u00a0]+/, (blank) =>
      blank.replaceAll('\t', '    ').replace(/ /g, '\u00a0'),
    );
  for (let i = 0; i <= content.length; i++) {
    if (i === 0 || isBreak(content[i - 1])) trim(i, 1, indent);
    if (i === content.length || isBreak(content[i])) {
      trim(i - 1, -1, (text) => text.replace(/[ \t]+$/, ''));
    }
  }
}

/** Joins neighbours and lets emphasis run across a break. */
function tidy(content: JSONContent[]): JSONContent[] {
  const out: JSONContent[] = [];
  content.forEach((atom, i) => {
    if (atom.text !== undefined) pushText(out, atom.text, atom.marks ?? []);
    else if (isBreak(atom)) {
      const next = content[i + 1]?.marks ?? [];
      const marks = (content[i - 1]?.marks ?? []).filter(
        (mark) =>
          mark.type !== 'code' &&
          next.some((other) => markKey(other) === markKey(mark)) &&
          // A link that is its own address ends with it, so two of them stay two.
          !(mark.type === 'link' && address(mark, [content[i - 1]!])),
      );
      // A bare newline only holds between two lines of text; elsewhere it is `<br>`.
      const inside =
        i > 0 && i < content.length - 1 && !isBreak(content[i - 1]) && !isBreak(content[i + 1]);
      out.push({ type: inside ? atom.type : 'hardBreak', marks });
    } else out.push(atom);
  });
  return out;
}

function arrange(content: JSONContent[], context: Context): JSONContent[] {
  let atoms = splitLines(content, context);
  if (context === 'cell') atoms = atoms.flatMap(cellCode);
  trimLines(atoms);
  atoms = tidy(atoms.filter((atom) => atom.text !== ''));
  // Bold or italic on blanks is nothing to see.
  const blank = atoms.every(
    (atom) =>
      atom.text !== undefined &&
      !atom.text.trim() &&
      !atom.marks?.some((mark) => mark.type === 'code' || mark.type === 'link'),
  );
  return blank ? [] : atoms;
}

// Spelling

const PUNCTUATION = /[!-/:-@[-`{-~]/g;
// A closing bracket is escaped only where it could end a link or an image. Elsewhere `\)`
// and `\]` are left to whoever typed them, as in LaTeX.
const OPENING = /[!-(*-/:-@[\\^-`{-~]/g;
// The lookbehind stops a long word from being scanned again from each of its letters.
const URL =
  /((?:(?:https?|ftp):\/\/|www\.)[^\s<]+|(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]*[\p{L}\d])+)/iu;
const AUTOLINK = new RegExp(`^${URL.source}$`, 'iu');
const ENTITY = /&(?=(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);)/gi;
// A pair of brackets needs no escape when nothing around it can give it a meaning.
const BRACKETS = /(?<![[\]])(\[(?:[^![\]\n^][^[\]\n]*)?\](?![([\]:]))|[[\]]/g;
const SEPARATORS = /[\u2028\u2029]/g;
const TASK_BOX = /^\[\s*[xX]?\s*\]$/;

const escapeSyntax = (text: string, linked: boolean) =>
  text
    .replace(/[\\`*~]/g, '\\$&')
    .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\_')
    .replace(/<(?=\S)/g, '\\<')
    .replace(ENTITY, '&amp;')
    .replace(BRACKETS, (found, pair: string | undefined, at: number, whole: string) => {
      if (!pair) return found === ']' && !linked ? found : `\\${found}`;
      // At the start of a line `[x]` would be read back as a task.
      const task = TASK_BOX.test(pair) && !/\S[^\n]*$/.test(whole.slice(0, at));
      if (linked) return `\\[${pair.slice(1, -1)}\\]`;
      return task ? `\\${pair}` : pair;
    });

function escapeText(text: string, full: boolean, linked: boolean): string {
  // Nothing is escaped inside an address that will be linked as it stands.
  const escaped = full
    ? text.replace(linked ? PUNCTUATION : OPENING, '\\$&')
    : text
        .split(new RegExp(URL, 'giu'))
        .map((part, i) => (i % 2 && !linked ? part : escapeSyntax(part, linked)))
        .join('');
  // Inside a list `marked` would turn a tab into spaces, and a line or paragraph
  // separator ends a heading or a table.
  return escaped
    .replace(/\t/g, '&#9;')
    .replace(SEPARATORS, (char) => `&#x${char.charCodeAt(0).toString(16)};`);
}

const longestRun = (text: string) =>
  (text.match(/`+/g) ?? []).reduce((longest, run) => Math.max(longest, run.length), 0);

function codeSpan(text: string): string {
  const ticks = '`'.repeat(longestRun(text) + 1);
  const pad = /^`|`$/.test(text) || /^ .*[^ ].* $/.test(text) ? ' ' : '';
  return `${ticks}${pad}${text}${pad}${ticks}`;
}

function balanced(url: string) {
  let depth = 0;
  for (const char of url) {
    if (char === '(') depth++;
    else if (char === ')' && !depth--) return false;
  }
  return depth === 0;
}

function destination(href: unknown, title?: unknown): string {
  const url = String(href ?? '')
    .replace(/[\r\n]/g, '')
    .replace(/\\/g, '\\\\')
    .replace(ENTITY, '&amp;');
  const address = /[\s<>]/.test(url) || !balanced(url) ? `<${url.replace(/[<>]/g, '\\$&')}>` : url;
  const caption = title
    ? ` "${String(title).replace(/["\\]/g, '\\$&').replace(ENTITY, '&amp;')}"`
    : '';
  return address + caption;
}

const image = ({ attrs }: JSONContent) =>
  `![${String(attrs?.alt ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(PUNCTUATION, '\\$&')}](${destination(attrs?.src, attrs?.title)})`.replace(
    /\t/g,
    '&#9;',
  );

// Markdown reads no delimiter beside a blank, so emphasis neither starts nor ends on one.
const isBlank = (atom: JSONContent) =>
  isBreak(atom) || (atom.text !== undefined && !isCode(atom) && !atom.text.trim());

/** Gives the blanks at the ends of emphasised text atoms of their own. */
function splitBlanks(atom: JSONContent): JSONContent[] {
  const { text } = atom;
  if (text === undefined || isCode(atom) || !atom.marks?.some(isEmphasis)) return [atom];
  const start = text.length - text.trimStart().length;
  const end = Math.max(start, text.trimEnd().length);
  return [text.slice(0, start), text.slice(start, end), text.slice(end)]
    .filter(Boolean)
    .map((part) => ({ ...atom, text: part }));
}

// Which mark is left whole when two cross: a link first, then a line through the text.
const level = (mark: Mark) => (mark.type === 'link' ? 2 : mark.type === 'strike' ? 1 : 0);

/** The text of a link that is nothing but its own address. */
function address(link: Mark, content: JSONContent[]): string | undefined {
  const [only] = content;
  const text = only?.text;
  if (content.length !== 1 || !text || isCode(only) || link.attrs?.title) return undefined;
  const href = link.attrs?.href as string;
  const same = href === text || href === `mailto:${text}` || href === `http://${text}`;
  return same && AUTOLINK.test(text) ? text : undefined;
}

/** Inline content as Markdown: links outermost, code innermost, emphasis properly nested. */
function emit(atoms: JSONContent[], style: Style): string {
  const content = atoms.flatMap(splitBlanks);
  // How far each mark of an atom runs unbroken.
  const ends: Map<string, number>[] = [];
  for (let i = content.length - 1; i >= 0; i--) {
    ends[i] = new Map();
    for (const mark of content[i]!.marks ?? []) {
      const key = markKey(mark);
      // Two addresses that touch are two links, even when they match.
      const alone = mark.type === 'link' && (style.apart || address(mark, [content[i]!]));
      ends[i]!.set(key, (!alone && ends[i + 1]?.get(key)) || i + 1);
    }
  }

  const open = new Set<string>();
  /** Where a bare address has just ended. */
  let joined = -1;
  const pending = (atom: JSONContent) =>
    (atom.marks ?? []).filter((mark) => mark.type !== 'code' && !open.has(markKey(mark)));

  function leaf(i: number, to: number): [string, number] {
    const atom = content[i]!;
    if (isBreak(atom)) {
      if (atom.type === 'softBreak') return ['\n', i + 1];
      const inside =
        i > 0 && i < content.length - 1 && !isBreak(content[i - 1]) && !isBreak(content[i + 1]);
      return [atom.type === 'hardBreak' && inside ? '\\\n' : '<br>', i + 1];
    }
    if (atom.type === 'image') return [image(atom), i + 1];
    if (!isCode(atom)) {
      // What touches a bare address stays as typed, or the address would take the backslash.
      const [tail] = i === joined ? /^[^\s<]*/.exec(atom.text!)! : [''];
      const rest = atom.text!.slice(tail.length);
      return [tail + escapeText(rest, style.full, linked()), i + 1];
    }
    let [code, next] = [atom.text!, i + 1];
    while (
      next < to &&
      content[next]!.text &&
      isCode(content[next]) &&
      !pending(content[next]!).length
    ) {
      code += content[next++]!.text;
    }
    return [codeSpan(code), next];
  }

  const linked = () => open.size > 0 && [...open].some((key) => key.startsWith('link '));

  /** A blank that emphasis steps around. One that begins a link belongs to the link. */
  const gap = (i: number) =>
    isBlank(content[i]!) && pending(content[i]!).every((mark) => mark.type !== 'link');

  /** Ends emphasis early where a mark that must stay whole starts inside and runs on. */
  function clip(mark: Mark, from: number, end: number, to: number): number {
    for (let i = from + 1; i < end; i++) {
      const before = content[i - 1]!.marks ?? [];
      const crosses = pending(content[i]!).some(
        (other) =>
          level(other) > level(mark) &&
          !before.some((held) => markKey(held) === markKey(other)) &&
          Math.min(ends[i]!.get(markKey(other))!, to) > end,
      );
      if (crosses) end = i;
    }
    while (end > from + 1 && gap(end - 1)) end--;
    return end;
  }

  function run(from: number, to: number): string {
    let out = '';
    for (let i = from; i < to;) {
      // The mark that runs furthest goes outside.
      let best: Mark | undefined;
      let end = i;
      for (const mark of gap(i) ? [] : pending(content[i]!)) {
        const reach = Math.min(ends[i]!.get(markKey(mark))!, to);
        const outer = reach === end && RANK.indexOf(mark.type) < RANK.indexOf(best!.type);
        if (reach > end || outer) [best, end] = [mark, reach];
      }
      if (!best) {
        const [text, next] = leaf(i, to);
        out += text;
        i = next;
        continue;
      }
      if (best.type !== 'link') end = clip(best, i, end, to);
      open.add(markKey(best));
      // `<www.…>` is not a link, so only the bare form of those will do.
      const own =
        best.type === 'link' && style.own !== 'link' && !pending(content[i]!).length
          ? address(best, content.slice(i, end))
          : undefined;
      const alone =
        style.own === 'bare' ? own : own && !/^www\./i.test(own) ? `<${own}>` : undefined;
      // A delimiter or bracket between an address and what follows keeps them apart.
      if (!alone) joined = -1;
      const inner = alone ?? run(i, end);
      open.delete(markKey(best));
      if (best.type === 'link') {
        // `!` before a link would make it an image.
        if (!alone) out = out.replace(/(?<!\\)!$/, '\\!');
        out += alone ?? `[${inner}](${destination(best.attrs?.href, best.attrs?.title)})`;
      } else {
        const delimiter =
          best.type === 'bold' ? style.bold : best.type === 'italic' ? style.italic : '~~';
        out += delimiter + inner + delimiter;
      }
      // A web address takes everything up to a space; a mail address stops by itself.
      joined = alone !== undefined && alone === own && !own.includes('@') ? end : -1;
      i = end;
    }
    return out;
  }

  return run(0, content.length);
}

/** Literal text must not be read as a heading, list, quote, rule or table. */
const escapeLineStart = (line: string) =>
  line
    .replace(/^(#{1,6})(?=\s|$)/, '\\$1')
    .replace(/^[-+](?=\s|$)/, '\\$&')
    .replace(/^>/, '\\>')
    .replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2')
    .replace(/^(?=[|:]*-[\s|:-]*$)/, '\\')
    .replace(/^(?==+[ \t]*$)/, '\\');

// Other blanks at the edge of a line would be trimmed away.
const entity = (blank: string) =>
  Array.from(blank, (char) =>
    char === '\u00a0' ? '&nbsp;' : char === ' ' ? ' ' : `&#x${char.charCodeAt(0).toString(16)};`,
  ).join('');

function spell(content: JSONContent[], style: Style, context: Context): string {
  const markdown = emit(content, style)
    .split('\n')
    .map((line) => escapeLineStart(line).replace(/^\s+|(?<!\s)\s+(?=\\?$)/g, entity))
    .join('\n');
  if (context === 'heading') return markdown.replace(/(^|\s)(#+)$/, '$1\\$2');
  // Every pipe in a cell needs a backslash of its own.
  return context === 'cell'
    ? markdown.replace(/(\\*)\|/g, (found, slashes: string) =>
        slashes.length % 2 ? found : `${slashes}\\|`,
      )
    : markdown;
}

// Reading back

/** What the content says: its text and the marks on it, however it is split up. */
function signature(content: JSONContent[]) {
  const parts: [string, string][] = [];
  const addresses: string[] = [];
  const say = (text: string, marks: string) => {
    const previous = parts.at(-1);
    if (previous && previous[1] === marks) previous[0] += text;
    else parts.push([text, marks]);
  };
  for (const atom of content) {
    const link = atom.marks?.find((mark) => mark.type === 'link');
    // The reader links a bare address by itself.
    const own = link && atom.text && address(link, [atom]);
    if (own) addresses.push(own);
    const kept = (atom.marks ?? []).filter((mark) => mark !== link || !own);
    const key = (list: Mark[]) => list.map(markKey).sort().join();
    const marks = key(kept);
    // Bold or italic on a blank is nothing to see.
    const blankMarks = isCode(atom) ? marks : key(kept.filter((mark) => !isEmphasis(mark)));
    if (atom.type === 'image') {
      const { src, alt, title } = atom.attrs ?? {};
      say(JSON.stringify([String(src ?? ''), alt || '', title || '']), `image ${marks}`);
    } else if (atom.type === 'softBreak') say('\n', '');
    else if (isBreak(atom)) say('\u21b5', 'break');
    else {
      for (const part of atom.text!.split(/(\n|[^\S\n]+)/)) {
        if (part) say(part, part === '\n' ? '' : part.trim() ? marks : blankMarks);
      }
    }
  }
  return { text: JSON.stringify(parts), addresses };
}

function reads(markdown: string, content: JSONContent[], context: Context): boolean {
  const source =
    context === 'heading'
      ? `## ${markdown}`
      : context === 'cell'
        ? `| ${markdown} |\n| --- |`
        : markdown;
  const { tokens, content: found } = readBlocks(source);
  const type = context === 'text' ? 'paragraph' : context === 'heading' ? 'heading' : 'table';
  if (found.length !== 1 || found[0]!.type !== type) return false;
  const [block] = found;
  const inline = context === 'cell' ? block!.content![0]!.content![0]!.content![0]! : block!;
  const read = signature(inline.content ?? []);
  const meant = signature(content);
  return (
    read.text === meant.text &&
    meant.addresses.every((url) => read.addresses.includes(url)) &&
    !FRAGILE.test(prose(tokens))
  );
}

// `marked` misreads a link label whose code holds a backtick or an escaped bracket, so
// that code becomes text.
const withoutLinkedCode = (content: JSONContent[]) =>
  content.map((atom) =>
    /`|\\[[\]]/.test(atom.text ?? '') && atom.marks?.some((mark) => mark.type === 'link')
      ? { ...atom, marks: atom.marks.filter((mark) => mark.type !== 'code') }
      : atom,
  );

/** One unbroken stretch of bold, italic or strike. */
interface Run {
  mark: Mark;
  from: number;
  to: number;
}

function runs(units: JSONContent[]): Run[] {
  return EMPHASIS.flatMap((type) => {
    const found: Run[] = [];
    units.forEach((unit, i) => {
      const mark = unit.marks?.find((held) => held.type === type);
      if (!mark) return;
      const previous = found.at(-1);
      if (previous?.to === i) previous.to++;
      else found.push({ mark, from: i, to: i + 1 });
    });
    return found;
  });
}

const addRuns = (units: JSONContent[], added: Run[]) =>
  units.map((unit, i) => {
    const marks = added.filter(({ from, to }) => i >= from && i < to).map(({ mark }) => mark);
    return marks.length ? { ...unit, marks: [...(unit.marks ?? []), ...marks] } : unit;
  });

function verified(content: JSONContent[], context: Context): string {
  const attempt = (meant: JSONContent[]) => {
    for (const style of STYLES) {
      const markdown = spell(meant, style, context);
      if (reads(markdown, meant, context)) return markdown;
    }
    return undefined;
  };
  const exact = attempt(content);
  if (exact !== undefined) return exact;
  // Emphasis that would come back as literal asterisks is narrowed to where it is read.
  let units = tidy(narrowEmphasis(content));
  const narrowed = attempt(units);
  if (narrowed !== undefined) return narrowed;

  let bare = tidy(withoutEmphasis(units));
  let best = attempt(bare);
  if (best === undefined) {
    units = withoutLinkedCode(units);
    bare = tidy(withoutEmphasis(units));
    best = attempt(bare);
  }
  if (best === undefined) return spell(bare, STYLES.at(-1)!, context);

  // What still cannot be spelled is dropped, and only that: the stretches go back on in
  // halves, each half that fails being halved again.
  let kept = withoutEmphasis(units);
  const restore = (group: Run[]) => {
    const next = addRuns(kept, group);
    const markdown = attempt(tidy(next));
    if (markdown !== undefined) [kept, best] = [next, markdown];
    else if (group.length > 1) {
      const half = Math.ceil(group.length / 2);
      restore(group.slice(0, half));
      restore(group.slice(half));
    }
  };
  restore(runs(units));
  return best;
}

// Nodes are immutable, so the same object is written the same way every time.
const lines: Record<Context, WeakMap<Node, string>> = {
  text: new WeakMap(),
  heading: new WeakMap(),
  cell: new WeakMap(),
};

function writeLine(block: Node, context: Context): string {
  let markdown = lines[context].get(block);
  if (markdown === undefined) {
    const content = arrange((block.content.toJSON() ?? []) as JSONContent[], context);
    markdown = content.length ? verified(content, context) : '';
    lines[context].set(block, markdown);
  }
  return markdown;
}

// Blocks

const LISTS = new Set(['bulletList', 'orderedList', 'taskList']);

// Two lists of one kind would be read as one, unless their markers differ. A bullet list
// and a checklist are told apart by their items.
function writeBlocks(nodes: readonly Node[]): string[] {
  let previous: string | undefined;
  let alternate = false;
  return nodes.map((block) => {
    const { name } = block.type;
    alternate = LISTS.has(name) && name === previous && !alternate;
    previous = name;
    return writeBlock(block, alternate);
  });
}

const items = new WeakMap<Node, [marker: string, markdown: string]>();

function writeItem(item: Node, marker: string): string {
  const known = items.get(item);
  if (known?.[0] === marker) return known[1];

  const [first, ...rest] = item.content.content;
  const box = item.type.name === 'taskItem' ? `[${item.attrs.checked ? 'x' : ' '}] ` : '';
  const text = first ? writeLine(first, 'text') : '';
  let markdown = marker;
  if (text || rest.length || box) {
    let body = text || '&nbsp;';
    writeBlocks(rest).forEach((block, i) => {
      // A nested list may follow its item's line directly, unless it would not interrupt it.
      // A line of `<br>` alone takes the lines below it for HTML.
      const tight =
        i === 0 &&
        LISTS.has(rest[0]!.type.name) &&
        /^(?:[-*]|1[.)]) /.test(block) &&
        // `- |` under a line would make the two a table.
        !/^-[ \t|:-]*(?:\n|$)/.test(block) &&
        !/^(?:<br>)+$/.test(body);
      body += (tight ? '\n' : '\n\n') + block;
    });
    const indent = ' '.repeat(marker.length + 1);
    markdown = `${marker} ${box}${body.replace(/\n(?=[^\n])/g, `\n${indent}`)}`;
  }
  items.set(item, [marker, markdown]);
  return markdown;
}

function writeList(list: Node, alternate: boolean): string {
  const ordered = list.type.name === 'orderedList';
  const start = (list.attrs.start as number | undefined) ?? 1;
  return list.content.content
    .map((item, i) => {
      const marker = ordered ? `${start + i}${alternate ? ')' : '.'}` : alternate ? '*' : '-';
      return writeItem(item, marker);
    })
    .join('\n');
}

function writeTable(table: Node): string {
  const rows = table.content.content.map((row) =>
    row.content.content.map((cell) =>
      cell.content.content.map((line) => writeLine(line, 'cell')).join('<br>'),
    ),
  );
  const columns = rows.reduce((most, row) => Math.max(most, row.length), 0);
  const widths = Array.from({ length: columns }, (_, i) =>
    rows.reduce((widest, row) => Math.max(widest, row[i]?.length ?? 0), 3),
  );
  const join = (cells: string[]) => `| ${cells.join(' | ')} |`;
  const row = (cells: string[]) => join(widths.map((width, i) => (cells[i] ?? '').padEnd(width)));
  const rule = widths.map((width, i) => {
    const align = table.firstChild?.maybeChild(i)?.attrs.align as string | undefined;
    const left = align === 'left' || align === 'center' ? ':' : '';
    const right = align === 'right' || align === 'center' ? ':' : '';
    return left + '-'.repeat(width - left.length - right.length) + right;
  });
  const [header = [], ...body] = rows;
  return [row(header), join(rule), ...body.map(row)].join('\n');
}

function writeCode(block: Node): string {
  const code = block.textContent;
  const language = String(block.attrs.language ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  // Only a tilde fence may be followed by a backtick.
  const mark = language.includes('`') ? '~' : '`';
  // Backslashes and entities are read in it, and a mark at its start would join the fence.
  const info = language
    .replace(/\\/g, '\\\\')
    .replace(ENTITY, '&amp;')
    .replace(/^(?=[`~])/, ' ');
  const runs = code.match(new RegExp(`${mark}+`, 'g')) ?? [];
  const fence = mark.repeat(runs.reduce((length, run) => Math.max(length, run.length + 1), 3));
  return code ? `${fence}${info}\n${code}\n${fence}` : `${fence}${info}\n${fence}`;
}

function writeBlock(block: Node, alternate: boolean): string {
  switch (block.type.name) {
    case 'paragraph':
      return writeLine(block, 'text') || '&nbsp;';
    case 'heading':
      return `${'#'.repeat(block.attrs.level as number)} ${writeLine(block, 'heading')}`.trimEnd();
    case 'codeBlock':
      return writeCode(block);
    case 'horizontalRule':
      return '---';
    case 'blockquote':
      return writeBlocks(block.content.content)
        .join('\n\n')
        .split('\n')
        .map((line) => (line ? `> ${line}` : '>'))
        .join('\n');
    case 'table':
      return writeTable(block);
    case 'bulletList':
    case 'orderedList':
    case 'taskList':
      return writeList(block, alternate);
    default:
      return '';
  }
}

const isEmptyParagraph = (block: Node) =>
  block.type.name === 'paragraph' && !writeLine(block, 'text');

export function writeDocument(doc: Node): string {
  const content = doc.content.content;
  let end = content.length;
  // Empty lines at the end are not kept.
  while (end && isEmptyParagraph(content[end - 1]!)) end--;
  const written = writeBlocks(content.slice(0, end));
  // `---` on the first line would start front matter.
  if (written[0] === '---') written[0] = '***';
  return written.join('\n\n');
}
