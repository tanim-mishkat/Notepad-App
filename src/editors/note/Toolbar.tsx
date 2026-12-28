import type { Editor } from '@tiptap/core';
import { useEditorState } from '@tiptap/react';
import {
  Bold,
  Code,
  Columns3,
  Heading,
  Italic,
  Link,
  List,
  ListChecks,
  ListOrdered,
  Redo2,
  Rows3,
  SquareCode,
  Strikethrough,
  Table,
  TextQuote,
  Trash2,
  Undo2,
  type LucideIcon,
} from 'lucide-react';
import { useRef, useState, type KeyboardEvent } from 'react';
import ActionList from '../../ui/ActionList';
import { anchorFrom, type Anchor } from '../../ui/anchor';
import Sheet from '../../ui/Sheet';
import LinkForm from './LinkForm';

interface Tool {
  label: string;
  icon: LucideIcon;
  run: (trigger: HTMLElement) => void;
  active?: boolean;
  disabled?: boolean;
  popup?: boolean;
}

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

  const open = (view: 'link' | 'table', anchor?: Anchor) =>
    setSheet(({ seq }) => ({ view, anchor, open: true, seq: seq + 1 }));
  const close = () => setSheet((previous) => ({ ...previous, open: false }));
  const chain = () => editor.chain().focus();

  const tools: Tool[] = [
    { label: 'Undo', icon: Undo2, run: () => chain().undo().run(), disabled: !state.canUndo },
    { label: 'Redo', icon: Redo2, run: () => chain().redo().run(), disabled: !state.canRedo },
    {
      label: 'Heading',
      icon: Heading,
      run: () => cycleHeading(editor),
      active: state.level !== undefined,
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
    },
    {
      label: 'Numbered list',
      icon: ListOrdered,
      run: () => chain().toggleOrderedList().run(),
      active: state.orderedList,
    },
    {
      label: 'Checklist',
      icon: ListChecks,
      run: () => chain().toggleTaskList().run(),
      active: state.taskList,
    },
    {
      label: 'Quote',
      icon: TextQuote,
      run: () => chain().toggleBlockquote().run(),
      active: state.blockquote,
    },
    { label: 'Inline code', icon: Code, run: () => chain().toggleCode().run(), active: state.code },
    {
      label: 'Code block',
      icon: SquareCode,
      run: () => chain().toggleCodeBlock().run(),
      active: state.codeBlock,
    },
    { label: 'Link', icon: Link, run: () => open('link'), active: state.link, popup: true },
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

  const tableAction = (label: string, icon: LucideIcon, run: () => void) => ({
    label,
    icon,
    onClick: () => {
      close();
      run();
    },
  });
  const tableActions = [
    tableAction('Add row', Rows3, () => chain().addRowAfter().run()),
    tableAction('Add column', Columns3, () => chain().addColumnAfter().run()),
    tableAction('Delete row', Rows3, () => chain().deleteRow().run()),
    tableAction('Delete column', Columns3, () => chain().deleteColumn().run()),
    tableAction('Delete table', Trash2, () => chain().deleteTable().run()),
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
      <div
        ref={bar}
        role="toolbar"
        aria-label="Formatting"
        onKeyDown={move}
        className="flex overflow-x-auto [scrollbar-width:none]"
      >
        <div className="mx-auto flex px-1">
          {tools.map(({ label, icon: Icon, run, active, disabled, popup }, index) => (
            <button
              key={label}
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
              className="grid size-11 shrink-0 place-items-center rounded-xl text-text transition active:scale-[0.94] active:bg-surface-2 aria-disabled:opacity-40 aria-pressed:bg-accent/15 aria-pressed:text-accent"
            >
              <Icon size={20} aria-hidden />
            </button>
          ))}
        </div>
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
