import { Placeholder } from '@tiptap/extensions';
import type { EditorView } from '@tiptap/pm/view';
import { EditorContent, useEditor } from '@tiptap/react';
import { useEffect, useRef, useState } from 'react';
import { noteExtensions } from './extensions';
import { isLossless } from './markdown';
import { fitCell, pasteMarkdown, trackShift } from './paste';
import { readDocument } from './read';
import Toolbar from './Toolbar';
import { writeDocument } from './write';
import './note.css';

const EXTENSIONS = [...noteExtensions, Placeholder.configure({ placeholder: 'Write' })];

// A click on a checkbox hands focus to the text. Space must leave it where it is.
function space(view: EditorView, event: KeyboardEvent): boolean {
  const box = event.target;
  if (event.key !== ' ' || !(box instanceof HTMLInputElement) || box.type !== 'checkbox')
    return false;
  event.preventDefault();
  const inside = box.closest('li')?.querySelector('div');
  if (event.type !== 'keydown' || !inside) return true;
  const at = view.posAtDOM(inside, 0) - 1;
  const { checked } = view.state.doc.nodeAt(at)!.attrs;
  view.dispatch(view.state.tr.setNodeAttribute(at, 'checked', !checked));
  return true;
}

const onKey = (view: EditorView, event: KeyboardEvent) => {
  trackShift(view, event);
  return space(view, event);
};

const EDITOR_PROPS = {
  attributes: {
    class: 'note-prose',
    role: 'textbox',
    'aria-label': 'Note',
    'aria-multiline': 'true',
  },
  handlePaste: pasteMarkdown,
  handleDOMEvents: { keydown: onKey, keyup: onKey },
  transformPasted: fitCell,
  scrollThreshold: 32,
  scrollMargin: 32,
};

interface Props {
  text: string;
  onChange: (text: string) => void;
  /** Text arriving from elsewhere cannot be shown here without losing some of it. */
  onUnsupported: () => void;
  autoFocus: boolean;
  /** Height covered by the on-screen keyboard. */
  keyboard: number;
}

export default function RichText({ text, onChange, onUnsupported, autoFocus, keyboard }: Props) {
  const [initial] = useState(() => readDocument(text));

  const editor = useEditor({
    extensions: EXTENSIONS,
    content: initial,
    autofocus: autoFocus ? 'end' : false,
    editorProps: EDITOR_PROPS,
    // Pasted `__init__` stays `__init__`.
    enablePasteRules: false,
    shouldRerenderOnTransaction: false,
    onUpdate: ({ editor }) => {
      const markdown = writeDocument(editor.state.doc);
      // Undone back to what was opened, the note returns to the text as it was.
      const next = markdown === opened.current.markdown ? opened.current.text : markdown;
      // Plugins also change the document, without changing what it says.
      if (next === held.current) return;
      held.current = next;
      onChange(next);
    },
  });

  // Also fills the block cache, so the first keystroke is as quick as the rest.
  const [first] = useState(() => ({ text, markdown: writeDocument(editor.state.doc) }));
  /** The text as it arrived, and the same document written as Markdown. */
  const opened = useRef(first);
  /** The text the autosave holds. */
  const held = useRef(text);

  // Text changed elsewhere replaces the document, without saving or taking focus.
  useEffect(() => {
    if (text === held.current) return;
    held.current = text;
    if (!isLossless(text)) return onUnsupported();
    const { from, to } = editor.state.selection;
    const doc = readDocument(text);
    editor.chain().setMeta('addToHistory', false).setContent(doc, { emitUpdate: false }).run();
    opened.current = { text, markdown: writeDocument(editor.state.doc) };
    const end = editor.state.doc.content.size;
    editor.commands.setTextSelection({ from: Math.min(from, end), to: Math.min(to, end) });
  }, [editor, text, onUnsupported]);

  useEffect(() => {
    if (keyboard && editor.isFocused) editor.commands.scrollIntoView();
  }, [editor, keyboard]);

  return (
    <>
      <EditorContent editor={editor} className="note-scroll min-h-0 flex-1" />
      <Toolbar
        editor={editor}
        className={`shrink-0 border-t border-line md:order-first md:border-t-0 md:border-b ${
          keyboard ? '' : 'pb-[env(safe-area-inset-bottom)] md:pb-0'
        }`}
      />
    </>
  );
}
