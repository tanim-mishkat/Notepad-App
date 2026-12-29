import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createItem, db } from '../db';
import type * as Actions from '../files/actions';
import { useToast } from '../ui/toast';
import KindScreen from './KindScreen';

const actions = vi.hoisted(() => ({ pickAndImport: vi.fn() }));
vi.mock('../files/actions', async (original) => ({
  ...(await original<typeof Actions>()),
  ...actions,
}));

beforeAll(() => {
  // jsdom's Blob cannot be stored in fake-indexeddb; Node's can.
  vi.stubGlobal('Blob', NodeBlob);
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
    this.dispatchEvent(new Event('close'));
  };
});

beforeEach(async () => {
  vi.clearAllMocks();
  history.replaceState(null, '', '/');
  await Promise.all(db.tables.map((table) => table.clear()));
});

afterEach(cleanup);

const image = (name: string) => createItem({ kind: 'image', name, blob: new Blob([name]) });
const file = (name: string) => createItem({ kind: 'file', name, blob: new Blob([name]) });
const pdf = (name: string) => createItem({ kind: 'pdf', name, blob: new Blob([name]) });

describe('opening several files from Images', () => {
  it('offers to convert the images together, leaving out what is not one', async () => {
    actions.pickAndImport.mockResolvedValue([
      await image('a.jpg'),
      await file('b.zip'),
      await image('c.png'),
    ]);
    render(<KindScreen kind="image" />);
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));

    // The sheet is a lazy import, which a busy machine takes its time over.
    const heading = await screen.findByRole('heading', { level: 2 }, { timeout: 15_000 });
    expect(heading.textContent).toBe('2 images');
    expect(location.pathname).toBe('/');
  }, 20_000);

  it.each([
    ['none of them an image', ['a.zip', 'b.zip']],
    ['only one of them an image', ['a.jpg', 'b.zip']],
  ])('stays in the list with no sheet, %s', async (_case, names) => {
    const created = [];
    for (const name of names) created.push(await (name.endsWith('.jpg') ? image : file)(name));
    actions.pickAndImport.mockResolvedValue(created);
    render(<KindScreen kind="image" />);
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));

    await waitFor(() => expect(actions.pickAndImport).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.querySelector('dialog')).toBeNull();
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
    expect(location.pathname).toBe('/');
  });
});

describe('the PDF screen', () => {
  // The sheet is a lazy import, which a busy machine takes its time over.
  const heading = async () =>
    (await screen.findByRole('heading', { level: 2 }, { timeout: 15_000 })).textContent;

  it('offers to merge several PDFs opened at once', async () => {
    actions.pickAndImport.mockResolvedValue([
      await pdf('a.pdf'),
      await file('b.zip'),
      await pdf('c.pdf'),
    ]);
    render(<KindScreen kind="pdf" />);
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));

    expect(await heading()).toBe('2 PDFs to one PDF');
    expect(screen.getByRole('button', { name: 'Merge' })).toBeTruthy();
    expect(location.pathname).toBe('/');
  }, 20_000);

  it('makes one PDF from images picked for it', async () => {
    actions.pickAndImport.mockResolvedValue([await image('a.jpg'), await image('b.png')]);
    render(<KindScreen kind="pdf" />);
    fireEvent.click(screen.getByRole('button', { name: 'From images' }));

    expect(await heading()).toBe('2 images to one PDF');
    expect(actions.pickAndImport.mock.calls[0]![0]).toContain('image/');
    expect(screen.getByRole('radio', { name: 'Fit' }).getAttribute('aria-checked')).toBe('true');
  }, 20_000);

  it('shows nothing when no image was picked', async () => {
    actions.pickAndImport.mockResolvedValue([]);
    render(<KindScreen kind="pdf" />);
    fireEvent.click(screen.getByRole('button', { name: 'From images' }));

    await waitFor(() => expect(actions.pickAndImport).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.querySelector('dialog')).toBeNull();
  });
});

describe('several images opened from Images', () => {
  it('can go into one PDF instead of being converted', async () => {
    actions.pickAndImport.mockResolvedValue([await image('a.jpg'), await image('c.png')]);
    render(<KindScreen kind="image" />);
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));

    fireEvent.click(await screen.findByRole('button', { name: 'As one PDF' }, { timeout: 15_000 }));
    await waitFor(
      () =>
        expect(
          screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent),
        ).toContain('2 images to one PDF'),
      { timeout: 15_000 },
    );
  }, 30_000);
});

describe('the Doc screen', () => {
  it('opens a Word file or starts one as a note, and says so', async () => {
    render(<KindScreen kind="doc" />);
    expect(await screen.findByText('Open a Word file, or write one as a note.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'New' }));

    await waitFor(async () => expect(await db.items.count()).toBe(1));
    const [note] = await db.items.toArray();
    expect(note.kind).toBe('note');
    await waitFor(() => expect(location.pathname).toContain(note.id));
    expect(useToast.getState().current?.message).toBe('Write here, then export as Word.');
  });
});
