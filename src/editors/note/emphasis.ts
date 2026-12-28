// `**Total:**500` is not bold in Markdown: the asterisks show. A delimiter needs a letter
// on its inner side or a space on its outer side (CommonMark "flanking").
import type { JSONContent } from '@tiptap/core';

export const EMPHASIS = ['bold', 'italic', 'strike'];
export const isEmphasis = (mark: { type: string }) => EMPHASIS.includes(mark.type);
const SPACE = /\s/u;
const PUNCTUATION = /[\p{P}\p{S}]/u;
const graphemes = new Intl.Segmenter();

const has = (node: JSONContent | undefined, type: string) =>
  !!node?.marks?.some((mark) => mark.type === type);

// What a delimiter sees: a line break or the edge is a space, an image is punctuation.
const textOf = (node?: JSONContent) =>
  !node || node.type?.endsWith('Break') ? ' ' : (node.text ?? '!');
const first = (node?: JSONContent) => String.fromCodePoint(textOf(node).codePointAt(0)!);
const last = (node?: JSONContent) => Array.from(textOf(node).slice(-2)).at(-1)!;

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
  return units;
}

export const withoutEmphasis = (content: JSONContent[]): JSONContent[] =>
  content.map((node) =>
    node.marks ? { ...node, marks: node.marks.filter((mark) => !isEmphasis(mark)) } : node,
  );
