import 'fake-indexeddb/auto';
import type { Editor } from '@tiptap/core';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushOpenEditor } from '../../app/autosave';
import type * as Db from '../../db';
import { createItem, getItem, type Item } from '../../db';
import { TopBarSlot } from '../../ui/topBarSlot';
import NoteEditor from './NoteEditor';

const save = vi.hoisted(() => vi.fn());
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
    expect(screen.getByText(/will be simplified/)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel', hidden: true }));
    expect(source().value).toBe(content);

    fireEvent.click(toggle());
    fireEvent.click(screen.getByRole('button', { name: 'Continue', hidden: true }));
    expect(box().textContent).toBe('kept');
    fireEvent.click(toggle());
    fireEvent.click(toggle());
    expect(box().textContent).toBe('kept');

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
});
