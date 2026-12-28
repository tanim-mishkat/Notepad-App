import { Fragment, Slice, type Node } from '@tiptap/pm/model';
import type { EditorView } from '@tiptap/pm/view';
import { toLinkHref } from './links';
import { isLossless, parseMarkdown } from './markdown';
import { lex } from './read';

// Headings, lists, fences, tables and quotes. `__init__` or `2 * 3 * 4` stay as copied.
const hasBlocks = (text: string) =>
  lex(text).some(
    (token) =>
      ['heading', 'list', 'blockquote', 'table'].includes(token.type) ||
      (token.type === 'code' && /^\s*(```|~~~)/.test(token.raw)),
  );

const inCell = ({ state }: EditorView) => {
  const { $from } = state.selection;
  return $from.depth > 1 && $from.node(-1).type.spec.tableRole !== undefined;
};

/** A table cell holds one paragraph, so pasted blocks become its lines. */
export function fitCell(slice: Slice, view: EditorView): Slice {
  const first = slice.content.firstChild;
  if (!inCell(view) || !first || first.isInline || first.type.spec.tableRole) return slice;
  const { paragraph, hardBreak } = view.state.schema.nodes;
  const inline: Node[] = [];
  slice.content.descendants((node) => {
    if (!node.isTextblock) return true;
    if (inline.length) inline.push(hardBreak!.create());
    node.forEach((child) => inline.push(child));
    return false;
  });
  return new Slice(Fragment.from(paragraph!.create(null, inline)), 1, 1);
}

function literalSlice(view: EditorView, text: string): Slice {
  const { schema, selection } = view.state;
  const marks = selection.$from.marks();
  const paragraphs = text.split(/\r\n?|\n/).map((line) => {
    const content = line ? schema.text(line, marks) : null;
    return schema.nodes.paragraph!.create(null, content);
  });
  return fitCell(new Slice(Fragment.from(paragraphs), 1, 1), view);
}

// Ctrl or Cmd with Shift pastes the text as it is.
let shift = false;
export const trackShift = (_: EditorView, event: KeyboardEvent): boolean => {
  shift = event.shiftKey;
  return false;
};

/** Plain text goes in exactly as copied, unless it is clearly a piece of Markdown. */
export function pasteMarkdown(view: EditorView, event: ClipboardEvent): boolean {
  const data = event.clipboardData;
  if (!data || (data.getData('text/html') && !shift)) return false;
  const text = data.getData('text/plain');
  const { selection, schema } = view.state;
  if (!text || selection.$from.parent.type.spec.code) return false;
  // An address pasted over a selection links it.
  if (!selection.empty && !/\s/.test(text) && toLinkHref(text)) return false;

  let slice: Slice;
  if (!shift && !inCell(view) && isLossless(text) && hasBlocks(text)) {
    const { content } = schema.nodeFromJSON(parseMarkdown(text));
    slice = new Slice(content, 0, 0);
  } else slice = literalSlice(view, text);
  view.dispatch(view.state.tr.replaceSelection(slice).scrollIntoView());
  return true;
}
