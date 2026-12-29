import { Fragment, Slice, type Node, type Schema } from '@tiptap/pm/model';
import type { EditorView } from '@tiptap/pm/view';
import { toLinkHref } from './links';
import { isLossless } from './markdown';
import { lex, readDocument } from './read';
import { writeDocument } from './write';

// Headings, lists, fences, tables and quotes. `__init__` or `2 * 3 * 4` stay as copied.
const hasBlocks = (text: string) =>
  lex(text).some(
    (token) =>
      ['heading', 'list', 'blockquote', 'table'].includes(token.type) ||
      (token.type === 'code' && /^\s*(```|~~~)/.test(token.raw)),
  );

// The only respellings a conversion may make: bullet and number markers, table rules.
const essence = (markdown: string) =>
  markdown
    .split(/\r\n?|\n/)
    .filter((line) => !(/^[>|: \t-]*$/.test(line) && line.includes('|') && line.includes('-')))
    .map((line) =>
      line
        .replace(/^([ \t>]*(?:[-+*][ \t]+)*)[*+](?=\s|$)/, '$1-')
        .replace(/^([ \t>]*\d{1,9})\)(?=\s|$)/, '$1.'),
    )
    .join('')
    .replace(/\s/g, '');

/** The text as rich content, if it is Markdown that would be stored as it was copied. */
function converted(schema: Schema, text: string): Node | undefined {
  // In this order: `isLossless` also turns away text too deep for the parser.
  if (!isLossless(text) || !hasBlocks(text)) return undefined;
  const doc = schema.nodeFromJSON(readDocument(text));
  return essence(writeDocument(doc)) === essence(text) ? doc : undefined;
}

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

  const doc = shift || inCell(view) ? undefined : converted(schema, text);
  const slice = doc ? new Slice(doc.content, 0, 0) : literalSlice(view, text);
  view.dispatch(view.state.tr.replaceSelection(slice).scrollIntoView());
  return true;
}
