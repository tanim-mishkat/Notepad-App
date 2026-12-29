import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { Blob as NodeBlob } from 'node:buffer';
import { useState, type ReactNode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createItem, db, getBlob, listChildren, type Item } from '../../db';
import { useToast } from '../../ui/toast';
import CompressSheet from './CompressSheet';
import type * as Engine from './engine';
import { PdfError } from './engine';
import { initialPages } from './organise';
import ResizeSheet from './ResizeSheet';
import SplitSheet from './SplitSheet';
import ToImagesSheet from './ToImagesSheet';

const engine = vi.hoisted(() => ({
  compress: vi.fn(),
  resizePages: vi.fn(),
  pageToImage: vi.fn(),
  assemble: vi.fn(),
}));
vi.mock('./engine', async (original) => ({ ...(await original<typeof Engine>()), ...engine }));
const platform = vi.hoisted(() => ({ saveFile: vi.fn(), shareFile: vi.fn(), pickFiles: vi.fn() }));
vi.mock('../../platform', () => platform);

const LETTER = { width: 612, height: 792 };
const A4 = { width: 595.28, height: 841.89 };
const refused = vi.fn();
const signal = expect.any(AbortSignal);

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
  platform.saveFile.mockResolvedValue(true);
  useToast.setState({ current: null });
  history.replaceState(null, '', '/');
  await Promise.all(db.tables.map((table) => table.clear()));
});

afterEach(cleanup);

/** A sheet that its own close puts away, as the screen does. */
function Host({ children }: { children: (open: boolean, close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(true);
  return children(open, () => setOpen(false));
}

async function original(bytes = 'the original, ten times the size of what is made of it') {
  const folder = await createItem({ kind: 'folder', name: 'Work' });
  const blob = new Blob([bytes]);
  const item = await createItem({ kind: 'pdf', name: 'Report.pdf', parentId: folder.id, blob });
  return { folder, item, blob };
}

const sheet = () => within(document.querySelector<HTMLElement>('dialog')!);
const press = (name: string | RegExp) =>
  fireEvent.click(sheet().getByRole('button', { name, hidden: true }));
const choose = (name: string) =>
  fireEvent.click(sheet().getByRole('radio', { name, hidden: true }));
const type = (name: string | RegExp, value: string) =>
  fireEvent.change(sheet().getByRole('textbox', { name, hidden: true }), { target: { value } });
const text = () => document.querySelector('dialog')!.textContent;
const names = async (folder: Item) => (await listChildren(folder.id)).map(({ name }) => name);
const bytes = async (item: Item) => (await getBlob(item.id))!.text();

describe('CompressSheet', () => {
  async function open() {
    const made = await original();
    render(
      <Host>
        {(shown, close) => (
          <CompressSheet
            open={shown}
            onClose={close}
            item={made.item}
            blob={made.blob}
            onRefused={refused}
          />
        )}
      </Host>,
    );
    return made;
  }
  const smaller = (size: number) => ({ blob: new Blob(['x'.repeat(size)]), changed: true });

  it('makes each level with its own settings, and once', async () => {
    engine.compress.mockImplementation(async (_blob, { level }) =>
      smaller(level === 'images' ? 27 : 11),
    );
    const { blob } = await open();

    await waitFor(() => expect(text()).toContain('50% smaller'));
    expect(engine.compress).toHaveBeenLastCalledWith(
      blob,
      { level: 'images', quality: 0.7, maxDpi: 150 },
      signal,
    );

    choose('Strong');
    expect(text()).toContain('no text to select or search');
    await waitFor(() => expect(text()).toContain('79% smaller'));
    expect(engine.compress).toHaveBeenLastCalledWith(
      blob,
      { level: 'raster', quality: 0.7, maxDpi: 130 },
      signal,
    );

    choose('Light');
    await waitFor(() => expect(text()).toContain('50% smaller'));
    expect(engine.compress).toHaveBeenCalledTimes(2);
  });

  it('saves the result as a new file beside the original, which stays as it was', async () => {
    engine.compress.mockResolvedValue(smaller(20));
    const { folder, item } = await open();
    await waitFor(() => expect(text()).toContain('smaller'));

    press('Save');
    await waitFor(async () =>
      expect(await names(folder)).toEqual(['Report (compressed).pdf', 'Report.pdf']),
    );
    const created = (await listChildren(folder.id))[0]!;
    await waitFor(() => expect(location.pathname).toBe(`/open/${created.id}`));
    expect(await bytes(created)).toBe('x'.repeat(20));
    expect(await bytes(item)).toContain('the original');
    expect(useToast.getState().current?.message).toBe('Saved');
  });

  it('hands the result to the device under the new name', async () => {
    engine.compress.mockResolvedValue(smaller(20));
    const { folder } = await open();
    await waitFor(() => expect(text()).toContain('smaller'));

    press('Export');
    await waitFor(() => expect(platform.saveFile).toHaveBeenCalled());
    expect(platform.saveFile.mock.calls[0]![1]).toBe('Report (compressed).pdf');
    expect(await names(folder)).toEqual(['Report.pdf']);
  });

  it('waits for the size when Save is pressed early, and saves what is smaller', async () => {
    let finish!: (made: { blob: Blob; changed: boolean }) => void;
    engine.compress.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { folder } = await open();
    await waitFor(() => expect(engine.compress).toHaveBeenCalled());

    press('Save');
    expect(await names(folder)).toEqual(['Report.pdf']);
    await act(async () => finish(smaller(20)));
    await waitFor(async () =>
      expect(await names(folder)).toEqual(['Report (compressed).pdf', 'Report.pdf']),
    );
    expect(await bytes((await listChildren(folder.id))[0]!)).toBe('x'.repeat(20));
  });

  it('saves nothing under that name when what Save waited for is no smaller', async () => {
    let finish!: (made: { blob: Blob; changed: boolean }) => void;
    engine.compress.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { folder, blob } = await open();
    await waitFor(() => expect(engine.compress).toHaveBeenCalled());

    press('Save');
    await act(async () => finish({ blob, changed: false }));
    await waitFor(() => expect(text()).toContain('Already as small as Light gets.'));
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 60)));
    expect(await names(folder)).toEqual(['Report.pdf']);
    expect(useToast.getState().current).toBeNull();
    expect(location.pathname).toBe('/');
    // Said once, as what it is: not as a save that failed.
    expect(text()).not.toContain('Could not save');
  });

  it('says when a level gains nothing, and offers the other', async () => {
    engine.compress.mockImplementation(async (blob, { level }) =>
      level === 'images' ? { blob, changed: false } : smaller(9),
    );
    await open();

    await waitFor(() => expect(text()).toContain('Already as small as Light gets.'));
    expect(sheet().getByRole('button', { name: 'Save', hidden: true })).toHaveProperty(
      'disabled',
      true,
    );
    press('Try Strong');
    await waitFor(() => expect(text()).toContain('smaller'));
    expect(
      sheet().getByRole('radio', { name: 'Strong', hidden: true }).getAttribute('aria-checked'),
    ).toBe('true');
  });

  it.each(['protected', 'damaged', 'too-large'] as const)(
    'shows a refusal (%s) in its own words and reports it',
    async (code) => {
      const error = new PdfError(code);
      engine.compress.mockRejectedValue(error);
      const { folder } = await open();

      await waitFor(() => expect(text()).toContain(`${error.message}.`));
      expect(text()).not.toContain('..');
      expect(refused).toHaveBeenCalledWith(error);
      expect(sheet().getByRole('button', { name: 'Save', hidden: true })).toHaveProperty(
        'disabled',
        true,
      );
      expect(await names(folder)).toEqual(['Report.pdf']);
    },
  );
});

describe('ResizeSheet', () => {
  async function open(pages = [A4, A4]) {
    const made = await original();
    render(
      <Host>
        {(shown, close) => (
          <ResizeSheet
            open={shown}
            onClose={close}
            item={made.item}
            blob={made.blob}
            pages={pages}
            onRefused={refused}
          />
        )}
      </Host>,
    );
    return made;
  }

  it.each([
    ['Letter', 'letter'],
    ['A4', 'a4'],
  ])('asks the engine for %s and saves beside the original', async (label, size) => {
    engine.resizePages.mockResolvedValue(new Blob(['resized']));
    // Neither is the size the pages have.
    const { folder, item, blob } = await open([{ width: 300, height: 400 }]);

    choose(label);
    expect(engine.resizePages).not.toHaveBeenCalled();
    press('Save');
    await waitFor(async () =>
      expect(await names(folder)).toEqual(['Report (resized).pdf', 'Report.pdf']),
    );
    expect(engine.resizePages).toHaveBeenCalledExactlyOnceWith(blob, size);
    expect(await bytes(item)).toContain('the original');
  });

  it('turns a typed size into points, in either unit', async () => {
    engine.resizePages.mockResolvedValue(new Blob(['resized']));
    const { blob } = await open();

    choose('Custom');
    choose('in');
    type(/Width/, '5');
    type(/Height/, '7.5');
    expect(text()).toContain('5 × 7.5 in');
    press('Export');
    await waitFor(() => expect(platform.saveFile).toHaveBeenCalled());
    expect(engine.resizePages).toHaveBeenLastCalledWith(blob, { width: 360, height: 540 });

    // The same size, said in the other unit.
    choose('mm');
    expect(sheet().getByRole('textbox', { name: /Width/, hidden: true })).toHaveProperty(
      'value',
      '127',
    );
    type(/Width/, '100');
    type(/Height/, '200');
    press('Export');
    await waitFor(() => expect(engine.resizePages).toHaveBeenCalledTimes(2));
    const size = engine.resizePages.mock.calls[1]![1] as { width: number; height: number };
    expect(size.width).toBeCloseTo(283.46, 1);
    expect(size.height).toBeCloseTo(566.93, 1);
  });

  it('has nothing to save while a typed size is not one, or changes nothing', async () => {
    await open([LETTER]);
    const save = () => sheet().getByRole('button', { name: 'Save', hidden: true });

    choose('Letter');
    expect(text()).toContain('Already this size.');
    expect(save()).toHaveProperty('disabled', true);

    choose('Custom');
    type(/Width/, '');
    expect(save()).toHaveProperty('disabled', true);
    choose('A4');
    expect(save()).toHaveProperty('disabled', false);
    expect(text()).toContain('Nothing is cut off.');
  });

  it('says mixed sizes are mixed', async () => {
    await open([A4, LETTER]);
    expect(text()).toContain('Mixed sizes');
  });

  it('shows a refusal in its own words and reports it', async () => {
    const error = new PdfError('protected');
    engine.resizePages.mockRejectedValue(error);
    const { folder } = await open([{ width: 300, height: 400 }]);

    press('Save');
    await waitFor(() => expect(text()).toContain('This PDF is protected and cannot be changed.'));
    expect(refused).toHaveBeenCalledWith(error);
    expect(await names(folder)).toEqual(['Report.pdf']);
  });
});

describe('ToImagesSheet', () => {
  async function open(selected: number[] = [], current = 0) {
    const made = await original();
    render(
      <Host>
        {(shown, close) => (
          <ToImagesSheet
            open={shown}
            onClose={close}
            item={made.item}
            doc={doc}
            current={current}
            selected={selected}
          />
        )}
      </Host>,
    );
    return made;
  }
  const picture = (page: number) => new Blob([`page ${page}`]);
  // The open document draws its own pages: the file is not read again for each.
  const image = vi.fn();
  const doc = {
    info: { pages: [A4, A4, LETTER, A4].map((size) => ({ ...size, rotation: 0 })) },
    image,
  } as unknown as Engine.PdfDocument;

  beforeEach(() => {
    image.mockImplementation(async (page: number) => picture(page));
  });

  it('shows one real page of what is chosen', async () => {
    await open();
    await waitFor(() => expect(text()).toContain('Page 1: 1240 × 1754 · 6 B'));
    expect(image).toHaveBeenLastCalledWith(0, { format: 'jpeg', dpi: 150 }, signal);
    expect(engine.pageToImage).not.toHaveBeenCalled();
  });

  it('makes every page with the chosen format and resolution, named by page', async () => {
    const { folder, item } = await open();
    choose('PNG');
    choose('Large');
    expect(text()).toContain('Page 1: 2480 × 3508');

    press('Save 4 images');
    await waitFor(async () => expect(await names(folder)).toHaveLength(5));
    expect((await names(folder)).sort()).toEqual([
      'Report p1.png',
      'Report p2.png',
      'Report p3.png',
      'Report p4.png',
      'Report.pdf',
    ]);
    const runs = image.mock.calls.filter(([, options]) => options.dpi === 300);
    expect(runs.slice(-4).map(([page, options]) => [page, options])).toEqual(
      [0, 1, 2, 3].map((page) => [page, { format: 'png', dpi: 300 }]),
    );
    const saved = (await listChildren(folder.id)).find(({ name }) => name === 'Report p3.png')!;
    expect(saved.kind).toBe('image');
    expect(await bytes(saved)).toBe('page 2');
    expect(await bytes(item)).toContain('the original');
    await waitFor(() => expect(useToast.getState().current?.message).toBe('4 saved'));
  });

  it('offers the page in view and the pages picked', async () => {
    const { folder } = await open([1, 3], 2);
    expect(
      sheet()
        .getAllByRole('radio', { hidden: true })
        .slice(-3)
        .map((radio) => radio.textContent),
    ).toEqual(['All 4', 'Page 3', 'Selected 2']);

    choose('Selected 2');
    await waitFor(() => expect(text()).toContain('Page 2: 1240 × 1754'));
    press('Save 2 images');
    await waitFor(async () =>
      expect((await names(folder)).sort()).toEqual([
        'Report p2.jpg',
        'Report p4.jpg',
        'Report.pdf',
      ]),
    );

    cleanup();
    await open([], 2);
    choose('Page 3');
    press('Save image');
    await waitFor(() =>
      expect(useToast.getState().current).toMatchObject({
        message: 'Saved',
        action: { label: 'Open' },
      }),
    );
  });

  it('carries on past a page that fails, and says which', async () => {
    const { folder } = await open();
    await waitFor(() => expect(text()).toContain('· 6 B'));
    image.mockImplementation(async (page: number) => {
      if (page === 1) throw new PdfError('unreadable');
      return picture(page);
    });

    press('Save 4 images');
    await waitFor(() => expect(text()).toContain('3 of 4 saved'));
    expect(text()).toContain('Report p2.jpg');
    expect(text()).toContain('Could not read this PDF.');
    expect(await names(folder)).toHaveLength(4);
  });

  it('shows where it is, and keeps what was saved when stopped', async () => {
    const { folder } = await open();
    await waitFor(() => expect(text()).toContain('· 6 B'));
    let release!: () => void;
    image.mockImplementation((page: number, _options, stop: AbortSignal) =>
      page < 1
        ? Promise.resolve(picture(page))
        : new Promise<Blob>((resolve, reject) => {
            release = () => resolve(picture(page));
            stop.addEventListener('abort', () => reject(stop.reason));
          }),
    );

    press('Save 4 images');
    await waitFor(() => expect(text()).toContain('2 of 4'));
    expect(text()).toContain('Report p2.jpg');
    expect(sheet().getByRole('progressbar', { hidden: true }).getAttribute('aria-valuenow')).toBe(
      '1',
    );

    press('Cancel');
    await waitFor(() => expect(useToast.getState().current?.message).toBe('1 of 4 saved'));
    release();
    expect((await names(folder)).sort()).toEqual(['Report p1.jpg', 'Report.pdf']);
  });
});

describe('SplitSheet', () => {
  async function open(count: number, selected: number[] = [], other?: Blob) {
    const made = await original();
    const pages = initialPages(count).pages;
    // The last page comes from another file, turned.
    const slots = other
      ? [...pages, { key: count, source: 1, page: 4, rotate: 90 as const }]
      : pages;
    render(
      <Host>
        {(shown, close) => (
          <SplitSheet
            open={shown}
            onClose={close}
            item={made.item}
            pages={slots}
            selected={selected}
            blobOf={(source) => (source === 0 ? made.blob : other!)}
            onRefused={refused}
          />
        )}
      </Host>,
    );
    return made;
  }
  const refs = (...pages: number[]) => pages.map((page) => ({ source: 0, page }));

  beforeEach(() => {
    engine.assemble.mockImplementation(async (_sources, pages: unknown[]) => {
      return new Blob([`part of ${pages.length}`]);
    });
  });

  it('makes one file a page', async () => {
    const { folder, item, blob } = await open(3);
    expect(text()).toContain('3 pages → 3 files');

    press('Split');
    await waitFor(async () =>
      expect((await names(folder)).sort()).toEqual([
        'Report p1.pdf',
        'Report p2.pdf',
        'Report p3.pdf',
        'Report.pdf',
      ]),
    );
    expect(engine.assemble.mock.calls.map(([sources, pages]) => [sources, pages])).toEqual([
      [[blob], refs(0)],
      [[blob], refs(1)],
      [[blob], refs(2)],
    ]);
    expect(await bytes(item)).toContain('the original');
    await waitFor(() => expect(useToast.getState().current?.message).toBe('3 saved'));
  });

  it('makes equal parts, the last with what is left', async () => {
    const { folder, blob } = await open(5);
    choose('Every…');
    type('Pages in each file', '2');
    expect(text()).toContain('5 pages → 3 files');

    press('Split');
    await waitFor(async () => expect(await names(folder)).toHaveLength(4));
    expect((await names(folder)).sort()).toEqual([
      'Report p1-2.pdf',
      'Report p3-4.pdf',
      'Report p5.pdf',
      'Report.pdf',
    ]);
    expect(engine.assemble.mock.calls.map(([sources, pages]) => [sources, pages])).toEqual([
      [[blob], refs(0, 1)],
      [[blob], refs(2, 3)],
      [[blob], refs(4)],
    ]);
  });

  it('will not split into one part', async () => {
    await open(3);
    choose('Every…');
    type('Pages in each file', '3');
    expect(sheet().getByRole('button', { name: 'Split', hidden: true })).toHaveProperty(
      'disabled',
      true,
    );
    type('Pages in each file', '');
    expect(sheet().getByRole('button', { name: 'Split', hidden: true })).toHaveProperty(
      'disabled',
      true,
    );
  });

  it('takes the selected pages out as one file, with only the files they come from', async () => {
    const other = new Blob(['another file']);
    const { folder, blob } = await open(4, [1, 4], other);
    expect(text()).toContain('2 pages → 1 file');

    press('Extract');
    await waitFor(async () =>
      expect((await names(folder)).sort()).toEqual(['Report (pages).pdf', 'Report.pdf']),
    );
    expect(engine.assemble).toHaveBeenCalledExactlyOnceWith(
      [blob, other],
      [
        { source: 0, page: 1 },
        { source: 1, page: 4, rotate: 90 },
      ],
      signal,
    );
    await waitFor(() =>
      expect(useToast.getState().current).toMatchObject({
        message: 'Saved',
        action: { label: 'Open' },
      }),
    );
  });

  it('stops at once when the file cannot be written from, and reports it', async () => {
    const error = new PdfError('protected');
    engine.assemble.mockRejectedValue(error);
    const { folder } = await open(3);

    press('Split');
    await waitFor(() => expect(text()).toContain('0 of 3 saved'));
    expect(text()).toContain('This PDF is protected and cannot be changed.');
    expect(engine.assemble).toHaveBeenCalledTimes(1);
    expect(refused).toHaveBeenCalledWith(error);
    expect(await names(folder)).toEqual(['Report.pdf']);
  });
});
