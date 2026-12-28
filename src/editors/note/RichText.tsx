import { Placeholder } from '@tiptap/extensions';
import { EditorContent, useEditor } from '@tiptap/react';
import { useEffect, useRef, useState } from 'react';
import { noteExtensions } from './extensions';
import { isLossless, parseMarkdown, serializeMarkdown } from './markdown';
import { pasteMarkdown } from './paste';
import Toolbar from './Toolbar';
import './note.css';

const EXTENSIONS = [...noteExtensions, Placeholder.configure({ placeholder: 'Write' })];

const EDITOR_PROPS = {
  attributes: {
    class: 'note-prose',
    role: 'textbox',
    'aria-label': 'Note',
    'aria-multiline': 'true',
  },
  handlePaste: pasteMarkdown,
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
  const [initial] = useState(() => {
    const doc = parseMarkdown(text);
    return { doc, markdown: serializeMarkdown(doc) };
  });
  /** The text the hook holds, and the document written as Markdown. */
  const seen = useRef(text);
  const written = useRef(initial.markdown);

  const editor = useEditor({
    extensions: EXTENSIONS,
    content: initial.doc,
    autofocus: autoFocus ? 'end' : false,
    editorProps: EDITOR_PROPS,
    shouldRerenderOnTransaction: false,
    onUpdate: ({ editor }) => {
      const next = serializeMarkdown(editor.getJSON());
      // Plugins also change the document, without changing what it says.
      if (next === written.current) return;
      written.current = seen.current = next;
      onChange(next);
    },
  });

  // Text changed elsewhere replaces the document, without saving or taking focus.
  useEffect(() => {
    if (text === seen.current) return;
    seen.current = text;
    if (!isLossless(text)) return onUnsupported();
    const doc = parseMarkdown(text);
    written.current = serializeMarkdown(doc);
    const { from, to } = editor.state.selection;
    editor.chain().setMeta('addToHistory', false).setContent(doc, { emitUpdate: false }).run();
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
