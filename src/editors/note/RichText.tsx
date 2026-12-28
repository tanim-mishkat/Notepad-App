import { Placeholder } from '@tiptap/extensions';
import { EditorContent, useEditor } from '@tiptap/react';
import { useEffect, useRef, useState } from 'react';
import { noteExtensions } from './extensions';
import { isLossless, parseMarkdown, serializeDocument } from './markdown';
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
  const [initial] = useState(() => parseMarkdown(text));

  const editor = useEditor({
    extensions: EXTENSIONS,
    content: initial,
    autofocus: autoFocus ? 'end' : false,
    editorProps: EDITOR_PROPS,
    shouldRerenderOnTransaction: false,
    onUpdate: ({ editor }) => {
      const next = serializeDocument(editor.state.doc);
      // Plugins also change the document, without changing what it says.
      if (next === written.current) return;
      written.current = seen.current = next;
      onChange(next);
    },
  });

  // Also fills the block cache, so the first keystroke is as quick as the rest.
  const [opened] = useState(() => serializeDocument(editor.state.doc));
  /** The text the hook holds, and the document written as Markdown. */
  const seen = useRef(text);
  const written = useRef(opened);

  // Text changed elsewhere replaces the document, without saving or taking focus.
  useEffect(() => {
    if (text === seen.current) return;
    seen.current = text;
    if (!isLossless(text)) return onUnsupported();
    const { from, to } = editor.state.selection;
    const doc = parseMarkdown(text);
    editor.chain().setMeta('addToHistory', false).setContent(doc, { emitUpdate: false }).run();
    written.current = serializeDocument(editor.state.doc);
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
