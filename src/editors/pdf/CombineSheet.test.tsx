import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { Blob as NodeBlob } from 'node:buffer';
import { useState } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createItem, db, getBlob, listChildren, type Item } from '../../db';
import type * as Actions from '../../files/actions';
import { dismissTop } from '../../ui/dismiss';
import { useToast } from '../../ui/toast';
import AddPagesSheet, { type Added } from './AddPagesSheet';
import CombineSheet from './CombineSheet';
import type * as Engine from './engine';
import { PdfError } from './engine';

const engine = vi.hoisted(() => ({ assemble: vi.fn(), imagesToPdf: vi.fn(), info: vi.fn() }));
vi.mock('./engine', async (original) => ({ ...(await original<typeof Engine>()), ...engine }));
const actions = vi.hoisted(() => ({ pickAndImport: vi.fn() }));
vi.mock('../../files/actions', async (original) => ({
  ...(await original<typeof Actions>()),
  ...actions,
}));

const done = vi.fn();
const signal = expect.any(AbortSignal);
const PAGE = { width: 612, height: 792, rotation: 0 };
/** A PDF's page count is the number in its bytes. */
const pagesOf = async (blob: Blob) => Number((await blob.text()).match(/\d+/)![0]);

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
  engine.imagesToPdf.mockResolvedValue(new Blob(['made of images']));
  engine.assemble.mockResolvedValue(new Blob(['merged']));
  engine.info.mockImplementation(async (blob: Blob) => ({
    pages: Array.from({ length: await pagesOf(blob) }, () => PAGE),
    encrypted: (await blob.text()).includes('locked'),
    readOnly: (await blob.text()).includes('locked') ? 'protected' : undefined,
    hasForm: false,
    bytes: blob.size,
  }));
  useToast.setState({ current: null });
  history.replaceState(null, '', '/');
  await Promise.all(db.tables.map((table) => table.clear()));
});

afterEach(cleanup);

const sheet = () => within(document.querySelector<HTMLElement>('dialog')!);
const press = (name: string | RegExp) =>
  fireEvent.click(sheet().getByRole('button', { name, hidden: true }));
const choose = (name: string) =>
  fireEvent.click(sheet().getByRole('radio', { name, hidden: true }));
const text = () => document.querySelector('dialog')!.textContent;
const heading = () => sheet().getByRole('heading', { level: 2, hidden: true }).textContent;
const texts = (blobs: Blob[]) => Promise.all(blobs.map((blob) => blob.text()));
const listed = () =>
  [...document.querySelectorAll('dialog ol li')].map(
    (row) => row.querySelector('.truncate')!.textContent,
  );

function Host({ items, openResult }: { items: Item[]; openResult?: boolean }) {
  const [open, setOpen] = useState(true);
  return (
    <CombineSheet
      open={open}
      items={items}
      onClose={() => setOpen(false)}
      onDone={done}
      openResult={openResult}
    />
  );
}

async function files(kind: 'image' | 'pdf', contents: Record<string, string>) {
  const folder = await createItem({ kind: 'folder', name: 'Work' });
  const items = [];
  for (const [name, bytes] of Object.entries(contents)) {
    items.push(await createItem({ kind, name, parentId: folder.id, blob: new Blob([bytes]) }));
  }
  return { folder, items };
}
const names = async (folder: Item) => (await listChildren(folder.id)).map(({ name }) => name);

describe('images to one PDF', () => {
  const photos = () => files('image', { 'a.jpg': 'first', 'b.png': 'second', 'c.jpg': 'third' });

  it('puts each picture on a page of its own size by default, in the order shown', async () => {
    const { folder, items } = await photos();
    const note = await createItem({ kind: 'note', name: 'Plan', content: 'x' });
    render(<Host items={[items[0]!, note, items[1]!, items[2]!]} />);
    expect(heading()).toBe('3 images to one PDF');

    press('Save');
    await waitFor(async () => expect(await names(folder)).toContain('a.pdf'));
    const [blobs, options, stop] = engine.imagesToPdf.mock.calls[0]!;
    expect(await texts(blobs)).toEqual(['first', 'second', 'third']);
    expect(options).toEqual({ page: 'fit', margin: 0 });
    expect(stop).toEqual(signal);
    const created = (await listChildren(folder.id)).find(({ name }) => name === 'a.pdf')!;
    expect(created.kind).toBe('pdf');
    expect(await (await getBlob(created.id))!.text()).toBe('made of images');
    // The pictures are still pictures.
    expect(await (await getBlob(items[0]!.id))!.text()).toBe('first');
    expect(done).toHaveBeenCalled();
    expect(useToast.getState().current).toMatchObject({
      message: 'Saved',
      action: { label: 'Open' },
    });
    expect(location.pathname).toBe('/');
  });

  it('follows the order, page size and margin that were chosen', async () => {
    const { folder, items } = await photos();
    render(<Host items={items} openResult />);

    // The last one first, with the keyboard.
    const grip = () => sheet().getByRole('button', { name: /^Move c\.jpg/, hidden: true });
    fireEvent.keyDown(grip(), { key: 'ArrowUp' });
    fireEvent.keyDown(grip(), { key: 'ArrowUp' });
    fireEvent.keyDown(grip(), { key: 'ArrowUp' });
    expect(listed()).toEqual(['c.jpg', 'a.jpg', 'b.png']);
    expect(sheet().getByRole('status', { hidden: true }).textContent).toBe('c.jpg, 1 of 3');
    choose('A4');
    choose('Small');

    press('Save');
    await waitFor(() => expect(location.pathname).toMatch(/^\/open\//));
    const [blobs, options] = engine.imagesToPdf.mock.calls[0]!;
    expect(await texts(blobs)).toEqual(['third', 'first', 'second']);
    expect(options).toEqual({ page: 'a4', margin: 18 });
    // Named for the picture that is first now, and opened.
    expect(await names(folder)).toContain('c.pdf');
    const created = (await listChildren(folder.id)).find(({ name }) => name === 'c.pdf')!;
    expect(location.pathname).toBe(`/open/${created.id}`);
  });

  it('says what went wrong and keeps nothing', async () => {
    engine.imagesToPdf.mockRejectedValue(new PdfError('bad-image'));
    const { folder, items } = await photos();
    render(<Host items={items} />);

    press('Save');
    await waitFor(() => expect(text()).toContain('Could not read this image.'));
    expect(await names(folder)).toHaveLength(3);
    expect(done).not.toHaveBeenCalled();
  });
});

describe('merging PDFs', () => {
  it('asks for every page of each file, one file after another', async () => {
    const { folder, items } = await files('pdf', { 'a.pdf': '2 pages', 'b.pdf': '3 pages' });
    render(<Host items={items} />);
    expect(heading()).toBe('2 PDFs to one PDF');
    expect(sheet().queryByRole('radiogroup', { hidden: true })).toBeNull();

    fireEvent.keyDown(sheet().getByRole('button', { name: /^Move a\.pdf/, hidden: true }), {
      key: 'ArrowDown',
    });
    press('Merge');
    await waitFor(async () => expect(await names(folder)).toContain('b (merged).pdf'));
    const [blobs, pages, stop] = engine.assemble.mock.calls[0]!;
    expect(await texts(blobs)).toEqual(['3 pages', '2 pages']);
    expect(pages).toEqual([
      { source: 0, page: 0 },
      { source: 0, page: 1 },
      { source: 0, page: 2 },
      { source: 1, page: 0 },
      { source: 1, page: 1 },
    ]);
    expect(stop).toEqual(signal);
    expect(await (await getBlob(items[0]!.id))!.text()).toBe('2 pages');
    expect(await (await getBlob(items[1]!.id))!.text()).toBe('3 pages');
  });

  it('names the file that cannot be merged, and writes nothing', async () => {
    const { folder, items } = await files('pdf', { 'a.pdf': '2 pages', 'b.pdf': '1 locked' });
    render(<Host items={items} />);

    press('Merge');
    await waitFor(() =>
      expect(text()).toContain('b.pdf: This PDF is protected and cannot be changed.'),
    );
    expect(engine.assemble).not.toHaveBeenCalled();
    expect(await names(folder)).toEqual(['a.pdf', 'b.pdf']);
  });

  it('needs two files', async () => {
    const { items } = await files('pdf', { 'a.pdf': '2 pages' });
    render(<Host items={items} />);
    expect(sheet().getByRole('button', { name: 'Merge', hidden: true })).toHaveProperty(
      'disabled',
      true,
    );
  });
});

describe('AddPagesSheet', () => {
  const added = vi.fn<(file: Added) => void>();

  async function open() {
    const made = await files('pdf', {
      'this.pdf': '4 pages',
      'other.pdf': '2 pages',
      'sealed.pdf': '1 locked',
    });
    const [item] = made.items;
    const close = vi.fn();
    render(<AddPagesSheet open onClose={close} item={item!} onAdd={added} />);
    await sheet().findByRole('button', { name: /other\.pdf/, hidden: true });
    return { ...made, close };
  }

  it('offers the other PDFs, not the one being arranged', async () => {
    await open();
    const rows = sheet()
      .getAllByRole('button', { hidden: true })
      .map((row) => row.textContent);
    expect(rows.some((row) => row.includes('other.pdf'))).toBe(true);
    expect(rows.some((row) => row.includes('this.pdf'))).toBe(false);
  });

  it('hands over the pages of the one picked', async () => {
    const { close } = await open();
    press(/other\.pdf/);
    await waitFor(() => expect(close).toHaveBeenCalled());
    const [file] = added.mock.calls[0]!;
    expect(file.name).toBe('other.pdf');
    expect(await file.blob.text()).toBe('2 pages');
    expect(file.pages).toEqual([PAGE, PAGE]);
  });

  it('adds nothing once it has been put away, and closes nothing later', async () => {
    let read!: () => void;
    const reading = new Promise<void>((resolve) => (read = resolve));
    const known = engine.info.getMockImplementation()!;
    engine.info.mockImplementation(async (blob: Blob) => {
      await reading;
      return known(blob);
    });
    const { close } = await open();
    press(/other\.pdf/);
    await waitFor(() => expect(engine.info).toHaveBeenCalled());

    // Put away while the file is still being read.
    act(() => void dismissTop());
    expect(close).toHaveBeenCalledTimes(1);
    await act(async () => read());
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 30)));
    expect(added).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);

    // Asked again, it adds as before.
    press(/other\.pdf/);
    await waitFor(() => expect(added).toHaveBeenCalledTimes(1));
  });

  it('turns away a protected file by name', async () => {
    const { close } = await open();
    press(/sealed\.pdf/);
    await waitFor(() =>
      expect(text()).toContain('sealed.pdf: This PDF is protected and cannot be changed.'),
    );
    expect(added).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it('imports from the device beside the document, and adds each PDF', async () => {
    const { folder, items, close } = await open();
    const fresh = await createItem({
      kind: 'pdf',
      name: 'new.pdf',
      parentId: folder.id,
      blob: new Blob(['5 pages']),
    });
    const stray = await createItem({ kind: 'image', name: 'x.jpg', blob: new Blob(['x']) });
    actions.pickAndImport.mockResolvedValue([fresh, stray]);

    press('From device');
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(actions.pickAndImport.mock.calls[0]![1]).toBe(items[0]!.parentId);
    expect(added.mock.calls.map(([file]) => [file.name, file.pages.length])).toEqual([
      ['new.pdf', 5],
    ]);
  });
});
