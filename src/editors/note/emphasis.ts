// `**Total:**500` is not bold in Markdown: the asterisks show. A delimiter needs a letter
// on its inner side or a space on its outer side (CommonMark "flanking").
import type { JSONContent } from '@tiptap/core';

const EMPHASIS = ['bold', 'italic', 'strike'];
const INLINE = [...EMPHASIS, 'code', 'link'];
const SPACE = /\s/u;
const PUNCTUATION = /[\p{P}\p{S}]/u;
const WORD = /[\p{L}\p{N}\p{M}]/u;
const graphemes = new Intl.Segmenter();

const has = (node: JSONContent | undefined, type: string) =>
  !!node?.marks?.some((mark) => mark.type === type);

/** Marks that put brackets or backticks between a delimiter and the text. */
const wrappers = (node?: JSONContent) =>
  JSON.stringify(node?.marks?.filter((mark) => mark.type === 'code' || mark.type === 'link') ?? []);

// What a delimiter sees: a line break or the edge is a space, an image is punctuation.
const textOf = (node?: JSONContent) =>
  !node || node.type === 'hardBreak' ? ' ' : (node.text ?? '!');
const first = (node?: JSONContent) => String.fromCodePoint(textOf(node).codePointAt(0)!);
const last = (node?: JSONContent) => Array.from(textOf(node).slice(-2)).at(-1)!;

// Ranges that cross are written with HTML tags, inside which escapes are not read.
function crosses(content: JSONContent[]): boolean {
  const since: Record<string, number> = {};
  return content.some((node, i) => {
    const before = content[i - 1];
    for (const type of INLINE) if (has(node, type) && !has(before, type)) since[type] = i;
    return INLINE.some(
      (ended) =>
        has(before, ended) &&
        !has(node, ended) &&
        INLINE.some((open) => has(before, open) && has(node, open) && since[open]! > since[ended]!),
    );
  });
}

/** False when every delimiter is certain to be read back. Looks at boundaries only. */
export function mayShowDelimiters(content: JSONContent[]): boolean {
  // The parser is not reliable with nested delimiters, so those are tried out too.
  const nested = content.some((node) => EMPHASIS.filter((type) => has(node, type)).length > 1);
  if (nested || crosses(content)) return true;
  for (let i = 0; i <= content.length; i++) {
    const [before, after] = [content[i - 1], content[i]];
    const toggled = EMPHASIS.filter((type) => has(before, type) !== has(after, type));
    if (!toggled.length) continue;
    // Nothing can start or stop inside backticks.
    if (toggled.length > 1 || (has(before, 'code') && has(after, 'code'))) return true;
    const opening = has(after, toggled[0]!);
    const inner = opening ? first(after) : last(before);
    const outer = opening ? last(before) : first(after);
    if (SPACE.test(outer)) continue;
    if (!WORD.test(inner) || wrappers(before) !== wrappers(after)) return true;
  }
  return false;
}

/** Takes a mark off the characters where its delimiter would not be read. */
export function narrowEmphasis(content: JSONContent[]): JSONContent[] {
  const units = content.flatMap((node) =>
    node.text === undefined
      ? [node]
      : Array.from(graphemes.segment(node.text), ({ segment }) => ({ ...node, text: segment })),
  );
  const sides = (i: number) => [last(units[i - 1]), first(units[i])] as const;
  const opens = (i: number) => {
    const [left, right] = sides(i);
    if (SPACE.test(right)) return false;
    return !PUNCTUATION.test(right) || SPACE.test(left) || PUNCTUATION.test(left);
  };
  const closes = (i: number) => {
    const [left, right] = sides(i);
    if (SPACE.test(left)) return false;
    return !PUNCTUATION.test(left) || SPACE.test(right) || PUNCTUATION.test(right);
  };
  const unmark = (i: number, type: string) => {
    units[i] = { ...units[i], marks: units[i]!.marks!.filter((mark) => mark.type !== type) };
  };

  for (const type of EMPHASIS) {
    // A code run takes a mark whole or not at all.
    for (let from = 0; from < units.length; from++) {
      if (!has(units[from], 'code')) continue;
      let to = from + 1;
      while (has(units[to], 'code')) to++;
      if (units.slice(from, to).some((unit) => !has(unit, type))) {
        for (let i = from; i < to; i++) if (has(units[i], type)) unmark(i, type);
      }
      from = to;
    }
    for (let i = 0; i < units.length; i++) {
      if (!has(units[i], type)) continue;
      let from = i;
      let to = i + 1;
      while (has(units[to], type)) to++;
      i = to;
      while (from < to && !opens(from)) unmark(from++, type);
      while (to > from && !closes(to)) unmark(--to, type);
    }
  }

  const merged: JSONContent[] = [];
  for (const unit of units) {
    const previous = merged.at(-1);
    const joins =
      unit.text !== undefined &&
      previous?.text !== undefined &&
      JSON.stringify(previous.marks ?? []) === JSON.stringify(unit.marks ?? []);
    if (joins) previous.text += unit.text!;
    else merged.push({ ...unit });
  }
  return merged;
}

export const withoutEmphasis = (content: JSONContent[]): JSONContent[] =>
  content.map((node) =>
    node.marks
      ? { ...node, marks: node.marks.filter((mark) => !EMPHASIS.includes(mark.type)) }
      : node,
  );
