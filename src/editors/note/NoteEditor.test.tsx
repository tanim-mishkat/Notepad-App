import 'fake-indexeddb/auto';
import type { Editor } from '@tiptap/core';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushOpenEditor } from '../../app/autosave';
import type * as Db from '../../db';
import type * as Markdown from './markdown';
import { createItem, getItem, type Item } from '../../db';
import { TopBarSlot } from '../../ui/topBarSlot';
import { canOpen } from './markdown';
import NoteEditor from './NoteEditor';
import { exportItem } from '../../files/actions';
import { toast } from '../../ui/toast';

const save = vi.hoisted(() => vi.fn());
const saveFile = vi.hoisted(() => vi.fn());
vi.mock('./markdown', async (importOriginal) => {
  const actual = await importOriginal<typeof Markdown>();
  return { ...actual, canOpen: vi.fn(actual.canOpen) };
});
vi.mock('../../ui/toast', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast: vi.fn(),
}));
vi.mock('../../platform', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  saveFile,
}));
vi.mock('../../db', async (importOriginal) => {
  const actual = await importOriginal<typeof Db>();
  save.mockImplementation(actual.saveNoteContent);
  return { ...actual, saveNoteContent: save };
});

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
  // jsdom has no layout; ProseMirror asks for it when it scrolls to the caret.
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
});

let slot: HTMLElement;

beforeEach(() => {
  localStorage.clear();
  save.mockClear();
  slot = document.body.appendChild(document.createElement('div'));
});

afterEach(() => {
  cleanup();
  slot.remove();
});

const view = (item: Item) => (
  <TopBarSlot value={slot}>
    <NoteEditor item={item} />
  </TopBarSlot>
);

async function open(content: string) {
  const item = await createItem({ kind: 'note', name: 'Test', content });
  return { item, ...render(view(item)) };
}

const box = () => screen.getByRole('textbox', { name: 'Note' });
const source = () => box() as HTMLTextAreaElement;
const rich = () => (box() as HTMLElement & { editor: Editor }).editor;
const toggle = () => screen.getByRole('button', { name: 'Markdown' });
const stored = async (id: string) => (await getItem(id))!;

// Not written the way the editor would write it.
const LOOSE = 'Setext\n===\n\n* star bullet\n* second\n\n```\ncode\n```\n';

describe('NoteEditor', () => {
  it('leaves a note untouched when it is only opened', async () => {
    const { item, unmount } = await open(LOOSE);
    act(() => {
      rich().commands.focus('end');
      rich().commands.setTextSelection(1);
      rich().commands.selectAll();
    });
    await flushOpenEditor(item.id);
    unmount();

    expect(save).not.toHaveBeenCalled();
    const after = await stored(item.id);
    expect(after.content).toBe(LOOSE);
    expect(after.editedAt).toBe(item.editedAt);
  });

  it('saves an edit as Markdown against the text it was typed on', async () => {
    const { item } = await open('Hello');
    act(() => {
      rich().commands.focus('end');
      rich().commands.insertContent(' world');
    });
    await flushOpenEditor(item.id);

    expect(save).toHaveBeenCalledWith(item.id, 'Hello world', 'Hello');
    expect((await stored(item.id)).content).toBe('Hello world');
  });

  it('shows text changed elsewhere without saving it back or taking focus', async () => {
    const { item, rerender } = await open('First');
    rerender(view({ ...item, content: 'Second **version**' }));

    await waitFor(() => expect(box().textContent).toBe('Second version'));
    await flushOpenEditor(item.id);
    expect(save).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(box());
  });

  it('does not take text from elsewhere for an edit, however it is written', async () => {
    const { item, rerender } = await open('First');
    rerender(view({ ...item, content: '* second\n' }));

    await waitFor(() => expect(box().textContent).toBe('second'));
    await flushOpenEditor(item.id);
    expect(save).not.toHaveBeenCalled();
  });

  it('pastes Markdown as plain text while Shift is held', async () => {
    await open('');
    const paste = () =>
      fireEvent.paste(box(), {
        clipboardData: { getData: (type: string) => (type === 'text/plain' ? '# Title' : '') },
      });

    fireEvent.keyDown(box(), { key: 'Shift', shiftKey: true });
    paste();
    expect(box().querySelector('h1')).toBeNull();
    expect(box().textContent).toBe('# Title');

    fireEvent.keyUp(box(), { key: 'Shift', shiftKey: false });
    act(() => {
      rich().commands.selectAll();
    });
    paste();
    expect(box().querySelector('h1')?.textContent).toBe('Title');
  });

  it('stays in Markdown when a switch cannot be made', async () => {
    const content = '<div>kept</div>';
    await open(content);
    vi.mocked(canOpen).mockReturnValueOnce(false);

    fireEvent.click(toggle());
    fireEvent.click(screen.getByRole('button', { name: 'Switch', hidden: true }));
    expect(source().value).toBe(content);
    expect(toast).toHaveBeenCalledWith('This note is too complex for the rich view.');
  });

  it('switches to Markdown when the new text cannot be shown in full', async () => {
    const { item, rerender } = await open('First');
    rerender(view({ ...item, content: 'foot[^1]\n\n[^1]: note' }));

    await waitFor(() => expect(source().value).toBe('foot[^1]\n\n[^1]: note'));
    expect(save).not.toHaveBeenCalled();
  });

  it('opens unsupported syntax as Markdown and asks once before simplifying', async () => {
    const content = '<div class="x">kept</div>';
    const { item } = await open(content);
    expect(source().value).toBe(content);
    expect(toggle().getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(toggle());
    expect(screen.getByText(/will simplify some/)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel', hidden: true }));
    expect(source().value).toBe(content);

    fireEvent.click(toggle());
    fireEvent.click(screen.getByRole('button', { name: 'Switch', hidden: true }));
    // Nothing is deleted: the tags stay as text.
    expect(box().textContent).toBe('<div class="x">kept</div>');
    fireEvent.click(toggle());
    fireEvent.click(toggle());
    expect(box().textContent).toBe(content);

    await flushOpenEditor(item.id);
    expect(save).not.toHaveBeenCalled();
  });

  it('keeps the text identical across mode switches and remembers the mode', async () => {
    const { item, unmount } = await open(LOOSE);
    fireEvent.click(toggle());
    expect(source().value).toBe(LOOSE);
    fireEvent.click(toggle());
    fireEvent.click(toggle());
    expect(source().value).toBe(LOOSE);
    await flushOpenEditor(item.id);
    expect(save).not.toHaveBeenCalled();

    unmount();
    render(view(item));
    expect(source().value).toBe(LOOSE);
  });

  it('refuses a script link and adds a safe one', async () => {
    const { item } = await open('site');
    act(() => {
      rich().commands.selectAll();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    const field = screen.getByRole('textbox', { name: 'Link address', hidden: true });
    const submit = () => fireEvent.click(screen.getByText('Save'));

    fireEvent.change(field, { target: { value: 'javascript:alert(1)' } });
    submit();
    expect(screen.getByRole('alert', { hidden: true }).textContent).toContain('web or email');

    fireEvent.change(field, { target: { value: 'example.com' } });
    submit();
    await flushOpenEditor(item.id);
    expect((await stored(item.id)).content).toBe('[site](https://example.com)');
  });

  it('keeps an image address through an edit', async () => {
    const { item } = await open('![chart](https://example.com/c.png)\n\ntext');
    expect(box().querySelector('img[src]')).toBeNull();
    act(() => {
      rich().commands.focus('end');
      rich().commands.insertContent('!');
    });
    await flushOpenEditor(item.id);
    expect((await stored(item.id)).content).toBe('![chart](https://example.com/c.png)\n\ntext!');
  });

  it('saves what is being typed before exporting the note', async () => {
    const { item } = await open('first');
    act(() => {
      rich().commands.focus('end');
      rich().commands.insertContent(' and last');
    });
    await exportItem(item.id, 'save');
    const [blob] = saveFile.mock.lastCall as [Blob];
    expect(await blob.text()).toBe('first and last');
  });

  it('restores the text as it was opened when the edit is undone', async () => {
    const { item } = await open(LOOSE);
    act(() => {
      rich().commands.focus('end');
      rich().commands.insertContent('!');
    });
    await flushOpenEditor(item.id);
    expect((await stored(item.id)).content).not.toBe(LOOSE);
    act(() => {
      rich().commands.undo();
    });
    await flushOpenEditor(item.id);
    expect((await stored(item.id)).content).toBe(LOOSE);
  });

  it('keeps text from elsewhere out of the undo history', async () => {
    const { item, rerender } = await open('mine');
    rerender(view({ ...item, content: 'theirs' }));
    await waitFor(() => expect(box().textContent).toBe('theirs'));
    act(() => {
      rich().commands.undo();
    });
    expect(box().textContent).toBe('theirs');
  });

  it('ticks a checkbox with Space and leaves the focus on it', async () => {
    const { item } = await open('- [ ] task');
    const check = box().querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    check.focus();
    fireEvent.keyDown(check, { key: ' ' });
    fireEvent.keyUp(check, { key: ' ' });
    expect(check.checked).toBe(true);
    expect(document.activeElement).toBe(check);
    await flushOpenEditor(item.id);
    expect((await stored(item.id)).content).toBe('- [x] task');
  });

  it('offers no block tools inside a table cell', async () => {
    await open('| a |\n| --- |\n| b |');
    act(() => {
      rich().commands.focus('start');
    });
    for (const name of ['Heading', 'Bullet list', 'Numbered list', 'Checklist', 'Code block']) {
      const tool = screen.getByRole('button', { name });
      await waitFor(() => expect(tool.getAttribute('aria-disabled')).toBe('true'));
    }
  });

  it('keeps a table whole when a divider is typed in a cell', async () => {
    await open('| a |\n| --- |\n| |');
    act(() => {
      rich().commands.focus('start');
      for (const char of '--- ') {
        const { view } = rich();
        const { from, to } = view.state.selection;
        const insert = () => view.state.tr.insertText(char, from, to);
        const handled = view.someProp('handleTextInput', (f) => f(view, from, to, char, insert));
        if (!handled) view.dispatch(insert());
      }
    });
    expect(box().querySelectorAll('table')).toHaveLength(1);
    expect(box().querySelector('hr')).toBeNull();
  });
});
