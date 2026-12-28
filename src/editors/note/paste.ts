import { Slice } from '@tiptap/pm/model';
import type { EditorView } from '@tiptap/pm/view';
import { parseMarkdown } from './markdown';

const MARKDOWN =
  /^ {0,3}(#{1,6} |[-*+] |\d{1,9}\. |> |```)|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^)\s]+\)|^\|.+\|[ \t]*\r?\n\|[ \t:|-]+$/m;

/** Formats pasted Markdown. Anything else, including HTML, is left to the editor. */
export function pasteMarkdown(view: EditorView, event: ClipboardEvent): boolean {
  const data = event.clipboardData;
  if (!data || data.getData('text/html')) return false;
  const text = data.getData('text/plain');
  if (!MARKDOWN.test(text) || view.state.selection.$from.parent.type.spec.code) return false;

  const { content } = view.state.schema.nodeFromJSON(parseMarkdown(text));
  // A single paragraph joins the line it is pasted into.
  const open = content.childCount === 1 && content.firstChild?.type.name === 'paragraph' ? 1 : 0;
  view.dispatch(view.state.tr.replaceSelection(new Slice(content, open, open)).scrollIntoView());
  return true;
}
