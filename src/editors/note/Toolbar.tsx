import type { Editor } from '@tiptap/core';
import { useEditorState } from '@tiptap/react';
import {
  Bold,
  ChevronRight,
  Code,
  Heading,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  Italic,
  Link,
  List,
  ListChecks,
  ListOrdered,
  Redo2,
  SquareCode,
  Strikethrough,
  Table,
  TextQuote,
  Undo2,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import ActionList from '../../ui/ActionList';
import { anchorFrom, type Anchor } from '../../ui/anchor';
import Sheet from '../../ui/Sheet';
import LinkForm from './LinkForm';

interface Tool {
  /** Stays the same when the label does not. */
  id?: string;
  label: string;
  icon: LucideIcon;
  run: (trigger: HTMLElement) => void;
  active?: boolean;
  disabled?: boolean;
  popup?: boolean;
  /** Set apart from the tool before it. */
  group?: boolean;
}

/** By level; 0 is a paragraph. */
const HEADINGS = [Heading, Heading1, Heading2, Heading3, Heading4, Heading5, Heading6];

const snapshot = ({ editor }: { editor: Editor }) => ({
  canUndo: editor.can().undo(),
  canRedo: editor.can().redo(),
  level: editor.getAttributes('heading').level as number | undefined,
  bold: editor.isActive('bold'),
  italic: editor.isActive('italic'),
  strike: editor.isActive('strike'),
  bulletList: editor.isActive('bulletList'),
  orderedList: editor.isActive('orderedList'),
  taskList: editor.isActive('taskList'),
  blockquote: editor.isActive('blockquote'),
  code: editor.isActive('code'),
  codeBlock: editor.isActive('codeBlock'),
  link: editor.isActive('link'),
  table: editor.isActive('table'),
});

function cycleHeading(editor: Editor) {
  const level = editor.getAttributes('heading').level as number | undefined;
  const chain = editor.chain().focus();
  if (level === undefined) chain.setHeading({ level: 1 }).run();
  else if (level < 3) chain.setHeading({ level: (level + 1) as 2 | 3 }).run();
  else chain.setParagraph().run();
}

const STEPS: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1 };

export default function Toolbar({ editor, className }: { editor: Editor; className: string }) {
  const state = useEditorState({ editor, selector: snapshot });
  // `seq` starts each sheet fresh; the content stays while it closes.
  const [sheet, setSheet] = useState<{
    view: 'link' | 'table';
    open: boolean;
    seq: number;
    anchor?: Anchor;
  }>({ view: 'link', open: false, seq: 0 });
  const [current, setCurrent] = useState(0);
  const bar = useRef<HTMLDivElement>(null);
  /** Tools are off screen to the right. */
  const [more, setMore] = useState(false);

  useEffect(() => {
    const row = bar.current!;
    const mark = () => {
      row.toggleAttribute('data-before', row.scrollLeft > 1);
      const after = row.scrollLeft + row.clientWidth < row.scrollWidth - 1;
      row.toggleAttribute('data-after', after);
      setMore(after);
    };
    mark();
    row.addEventListener('scroll', mark, { passive: true });
    const resized = window.ResizeObserver && new ResizeObserver(mark);
    resized?.observe(row);
    return () => {
      row.removeEventListener('scroll', mark);
      resized?.disconnect();
    };
  }, []);

  const open = (view: 'link' | 'table', anchor?: Anchor) =>
    setSheet(({ seq }) => ({ view, anchor, open: true, seq: seq + 1 }));
  const close = () => setSheet((previous) => ({ ...previous, open: false }));
  const chain = () => editor.chain().focus();
  // A table cell holds a line of text, so none of the block tools work in one.
  const inCell = state.table;

  function scrollOn() {
    const row = bar.current!;
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    // About a screen of tools, keeping the last ones seen in view.
    row.scrollBy({ left: row.clientWidth * 0.75, behavior: still ? 'auto' : 'smooth' });
  }

  const tools: Tool[] = [
    { label: 'Undo', icon: Undo2, run: () => chain().undo().run(), disabled: !state.canUndo },
    { label: 'Redo', icon: Redo2, run: () => chain().redo().run(), disabled: !state.canRedo },
    {
      id: 'Heading',
      label: state.level ? `Heading ${state.level}` : 'Heading',
      icon: HEADINGS[state.level ?? 0]!,
      run: () => cycleHeading(editor),
      active: state.level !== undefined,
      disabled: inCell,
      group: true,
    },
    { label: 'Bold', icon: Bold, run: () => chain().toggleBold().run(), active: state.bold },
    {
      label: 'Italic',
      icon: Italic,
      run: () => chain().toggleItalic().run(),
      active: state.italic,
    },
    {
      label: 'Strikethrough',
      icon: Strikethrough,
      run: () => chain().toggleStrike().run(),
      active: state.strike,
    },
    {
      label: 'Bullet list',
      icon: List,
      run: () => chain().toggleBulletList().run(),
      active: state.bulletList,
      disabled: inCell,
      group: true,
    },
    {
      label: 'Numbered list',
      icon: ListOrdered,
      run: () => chain().toggleOrderedList().run(),
      active: state.orderedList,
      disabled: inCell,
    },
    {
      label: 'Checklist',
      icon: ListChecks,
      run: () => chain().toggleTaskList().run(),
      active: state.taskList,
      disabled: inCell,
    },
    {
      label: 'Quote',
      icon: TextQuote,
      run: () => chain().toggleBlockquote().run(),
      active: state.blockquote,
      disabled: inCell,
      group: true,
    },
    { label: 'Inline code', icon: Code, run: () => chain().toggleCode().run(), active: state.code },
    {
      label: 'Code block',
      icon: SquareCode,
      run: () => chain().toggleCodeBlock().run(),
      active: state.codeBlock,
      disabled: inCell,
    },
    {
      label: 'Link',
      icon: Link,
      run: () => open('link'),
      active: state.link,
      popup: true,
      group: true,
    },
    {
      label: 'Table',
      icon: Table,
      run: (trigger) => {
        if (state.table) open('table', anchorFrom(trigger));
        else chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
      },
      active: state.table,
      popup: state.table,
    },
  ];

  // No icons: lucide has no matching pairs for adding and deleting rows and columns.
  const tableAction = (label: string, run: () => void) => ({
    label,
    onClick: () => {
      close();
      run();
    },
  });
  const tableActions = [
    tableAction('Add row', () => chain().addRowAfter().run()),
    tableAction('Add column', () => chain().addColumnAfter().run()),
    tableAction('Delete row', () => chain().deleteRow().run()),
    tableAction('Delete column', () => chain().deleteColumn().run()),
    tableAction('Delete table', () => chain().deleteTable().run()),
  ];

  // One tab stop; arrows move between the buttons.
  function move(event: KeyboardEvent) {
    const buttons = [...(bar.current?.querySelectorAll('button') ?? [])];
    const step = STEPS[event.key];
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? buttons.length - 1
          : step && (current + step + buttons.length) % buttons.length;
    if (next === undefined) return;
    event.preventDefault();
    buttons[next]?.focus();
  }

  return (
    <div className={className}>
      <div className="relative">
        <div
          ref={bar}
          role="toolbar"
          aria-label="Formatting"
          onKeyDown={move}
          className="note-tools flex overflow-x-auto [scrollbar-width:none]"
        >
          <div className="mx-auto flex px-1">
            {tools.map(({ id, label, icon: Icon, run, active, disabled, popup, group }, index) => (
              <button
                key={id ?? label}
                type="button"
                aria-label={label}
                title={label}
                aria-pressed={active}
                aria-disabled={disabled || undefined}
                aria-haspopup={popup ? 'dialog' : undefined}
                tabIndex={index === current ? 0 : -1}
                onFocus={() => setCurrent(index)}
                // Keeps the caret in the note and the keyboard up.
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => !disabled && run(event.currentTarget)}
                className={`grid size-11 shrink-0 place-items-center rounded-xl text-text transition active:scale-[0.94] active:bg-surface-2 aria-disabled:opacity-40 aria-pressed:bg-accent/15 aria-pressed:text-accent ${group ? 'ml-2' : ''}`}
              >
                <Icon size={20} aria-hidden />
              </button>
            ))}
          </div>
        </div>
        {/* For pointers only: the arrow keys already reach every tool. */}
        {more && (
          <button
            type="button"
            tabIndex={-1}
            aria-hidden
            onMouseDown={(event) => event.preventDefault()}
            onClick={scrollOn}
            className="absolute inset-y-0 right-0 grid w-9 place-items-center text-text-2 active:text-text"
          >
            <ChevronRight size={18} />
          </button>
        )}
      </div>

      <Sheet
        open={sheet.open}
        onClose={close}
        label={sheet.view === 'link' ? 'Link' : 'Table'}
        anchor={sheet.anchor}
      >
        {sheet.seq > 0 &&
          (sheet.view === 'link' ? (
            <LinkForm key={sheet.seq} editor={editor} onDone={close} />
          ) : (
            <ActionList actions={tableActions} />
          ))}
      </Sheet>
    </div>
  );
}
