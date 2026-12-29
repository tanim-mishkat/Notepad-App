import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Blob as NodeBlob } from 'node:buffer';
import { useImperativeHandle, useState, type ComponentType, type Ref } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createItem, db, getBlob, listChildren, type Item } from '../../db';
import ItemSheet from '../../files/ItemSheet';
import { closeSheet, openSheet } from '../../files/sheetStore';
import { dismissTop } from '../../ui/dismiss';
import { useToast } from '../../ui/toast';
import { TopBarSlot } from '../../ui/topBarSlot';
import type * as Engine from './engine';
import { PdfError } from './engine';
import type { LayerProps } from './PageView';
import PdfScreen from './PdfScreen';
import type { ViewerHandle } from './Viewer';

const engine = vi.hoisted(() => ({ open: vi.fn(), assemble: vi.fn(), info: vi.fn() }));
vi.mock('./engine', async (original) => ({ ...(await original<typeof Engine>()), ...engine }));
const platform = vi.hoisted(() => ({ saveFile: vi.fn(), shareFile: vi.fn(), pickFiles: vi.fn() }));
vi.mock('../../platform', () => platform);

// The pages are drawn in a real browser; here the viewer is where they would be.
// Its first page is laid out a pixel to a point, so that what is done on it can be told.
const viewer = vi.hoisted(() => ({ goTo: vi.fn(), page: 0 }));
vi.mock('./Viewer', () => ({
  default: function Viewer({
    ref,
    hits,
    asked,
    layer: Layer,
  }: {
    ref: Ref<ViewerHandle>;
    hits?: unknown[];
    asked?: number;
    layer?: ComponentType<LayerProps>;
  }) {
    useImperativeHandle(ref, () => ({
      goTo: viewer.goTo,
      zoomBy: () => {},
      resetZoom: () => {},
      page: () => viewer.page,
      centre: () => ({ page: viewer.page, x: 306, y: 396 }),
    }));
    return (
      <div data-testid="viewer" data-hits={hits ? 'on' : 'off'} data-asked={asked}>
        {Layer && <Layer page={0} size={{ width: 612, height: 792 }} view={1} />}
      </div>
    );
  },
}));

const PAGE = { width: 612, height: 792, rotation: 0 as const };

function fakeDoc(count: number, more: Partial<Engine.PdfInfo> = {}, words: string[] = []) {
  return {
    info: {
      pages: Array.from({ length: count }, () => PAGE),
      encrypted: false,
      hasForm: false,
      bytes: 10,
      ...more,
    },
    render: vi.fn(async () => {}),
    text: vi.fn(async (page: number) => [
      {
        text: words[page] ?? '',
        x: 10,
        y: 10,
        width: 100,
        height: 12,
        angle: 0,
        dir: 'ltr' as const,
        endOfLine: true,
      },
    ]),
    links: vi.fn(async () => []),
    destroy: vi.fn(),
  };
}

beforeAll(() => {
  // jsdom's Blob cannot be stored in fake-indexeddb; Node's can.
  vi.stubGlobal('Blob', NodeBlob);
  // Nothing is laid out here: the grid is told it has room.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      readonly changed: () => void;
      constructor(changed: () => void) {
        this.changed = changed;
      }
      observe() {
        this.changed();
      }
      disconnect() {}
    },
  );
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get: () => 800 });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { get: () => 2000 });
  Element.prototype.scrollIntoView ??= () => {};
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
  viewer.page = 0;
  engine.assemble.mockResolvedValue(new Blob(['arranged']));
  useToast.setState({ current: null });
  history.replaceState(null, '', '/');
  await Promise.all(db.tables.map((table) => table.clear()));
});

afterEach(cleanup);

/** The screen under a top bar, where it puts some of its buttons. */
function Screen({ item }: { item: Item }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <TopBarSlot value={slot}>
      <div ref={setSlot} />
      <PdfScreen item={item} />
    </TopBarSlot>
  );
}

async function show(doc: ReturnType<typeof fakeDoc> | PdfError) {
  if (doc instanceof PdfError) engine.open.mockRejectedValue(doc);
  else engine.open.mockResolvedValue(doc);
  const folder = await createItem({ kind: 'folder', name: 'Work' });
  const item = await createItem({
    kind: 'pdf',
    name: 'Report.pdf',
    parentId: folder.id,
    blob: new Blob(['the original']),
  });
  const view = render(<Screen item={item} />);
  return { folder, item, view };
}

const tools = (name = 'PDF tools') =>
  within(screen.getByRole('toolbar', { name }))
    .getAllByRole('button')
    .map((button) => button.getAttribute('aria-label'));
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const tile = (page: number) => screen.getByRole('button', { name: new RegExp(`^Page ${page}\\b`) });
const names = async (folder: Item) => (await listChildren(folder.id)).map(({ name }) => name);
const bytes = async (item: Item) => (await getBlob(item.id))!.text();
/** A promise settled from outside: for a file that is still being written. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const said = () => useToast.getState().current;
/** Time for what follows a goodbye to have been said, if it is going to be. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 60)));
const VIEW_TOOLS = ['Find', 'Pages', 'Mark up', 'Compress', 'Resize pages', 'Save as images'];
/** The rows of the file's own menu, as the top bar's More opens it. */
function menu(item: Item) {
  act(() => openSheet('actions', [item]));
  const sheet = document.querySelector<HTMLElement>('dialog[aria-label="Actions"]')!;
  const rows = within(sheet)
    .getAllByRole('button', { hidden: true })
    .map((row) => row.textContent);
  const text = sheet.textContent;
  act(closeSheet);
  return { rows, text };
}
const HANDS_ON = ['Duplicate', 'Share', 'Save copy', 'Export'];

async function sealed() {
  engine.open.mockImplementation(async (_blob: Blob, password?: string) => {
    if (!password) throw new PdfError('password');
    if (password !== 'letmein') throw new PdfError('wrong-password');
    return fakeDoc(2, { encrypted: true, readOnly: 'protected' });
  });
  const folder = await createItem({ kind: 'folder', name: 'Work' });
  const item = await createItem({
    kind: 'pdf',
    name: 'Report.pdf',
    parentId: folder.id,
    blob: new Blob(['sealed']),
  });
  render(<Screen item={item} />);
  return screen.findByLabelText('Password');
}

const arrange = async () => {
  await screen.findByTestId('viewer');
  press('Pages');
  await waitFor(() => tile(1));
};

describe('opening', () => {
  it('shows the tools of a file that can be changed', async () => {
    await show(fakeDoc(3));
    await screen.findByTestId('viewer');
    expect(tools()).toEqual(VIEW_TOOLS);
    expect(screen.getByRole('button', { name: 'Page 1 of 3. Go to page' }).textContent).toBe(
      '1 / 3',
    );
  });

  it('asks for the password, says when it is wrong, and opens with the right one', async () => {
    const field = await sealed();
    expect(screen.getByText('This PDF needs its password.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open' })).toHaveProperty('disabled', true);

    fireEvent.change(field, { target: { value: 'nope' } });
    press('Open');
    await screen.findByText('Wrong password.');
    expect(engine.open).toHaveBeenLastCalledWith(expect.anything(), 'nope');
    // Typing another one takes the complaint about the last away.
    fireEvent.change(field, { target: { value: 'letmein' } });
    expect(screen.queryByText('Wrong password.')).toBeNull();

    press('Open');
    await screen.findByTestId('viewer');
    // Opened, and still not to be rewritten.
    expect(tools()).toEqual(['Find']);
    expect(screen.getByText('Protected. View only.')).toBeTruthy();
  });

  it('tries the same wrong password again, and still takes the right one after', async () => {
    const field = await sealed();
    fireEvent.change(field, { target: { value: 'nope' } });
    press('Open');
    await screen.findByText('Wrong password.');

    press('Open');
    await waitFor(() => expect(engine.open).toHaveBeenCalledTimes(3));
    // Answered again, and ready for another.
    await screen.findByText('Wrong password.');
    expect(screen.getByRole('button', { name: 'Open' })).toHaveProperty('disabled', false);

    fireEvent.change(field, { target: { value: 'letmein' } });
    press('Open');
    await screen.findByTestId('viewer');
  });

  it('opens other bytes afresh, with nothing of what was arranged from the old', async () => {
    const before = fakeDoc(3);
    const { item, view } = await show(before);
    await arrange();
    fireEvent.click(tile(1));
    press('Delete');

    engine.open.mockResolvedValue(fakeDoc(5));
    view.rerender(<Screen item={{ ...item, size: item.size + 1 }} />);
    await screen.findByRole('button', { name: 'Page 1 of 5. Go to page' });
    expect(engine.open).toHaveBeenCalledTimes(2);
    expect(before.destroy).toHaveBeenCalled();
    expect(tools()).toEqual(VIEW_TOOLS);
  });

  it.each([
    ['unreadable', 'Could not read this PDF.'],
    ['too-large', 'PDF too large for this device.'],
  ] as const)('says why a file cannot be shown (%s), and still lets it out', async (code, said) => {
    const { item } = await show(new PdfError(code));
    await screen.findByText(said);
    expect(screen.queryByRole('toolbar')).toBeNull();

    platform.saveFile.mockResolvedValue(true);
    press('Save copy');
    await waitFor(() => expect(platform.saveFile).toHaveBeenCalled());
    expect(platform.saveFile.mock.calls[0]![1]).toBe(item.name);
  });

  it('is view only at once for a file too large to rewrite here', async () => {
    await show(fakeDoc(3, { readOnly: 'too-large' }));
    await screen.findByTestId('viewer');
    expect(tools()).toEqual(['Find']);
    expect(screen.getByText('Too large to change. View only.')).toBeTruthy();
  });

  it('closes the document it opened when the screen is left', async () => {
    const doc = fakeDoc(1);
    await show(doc);
    await screen.findByTestId('viewer');
    cleanup();
    expect(doc.destroy).toHaveBeenCalled();
  });
});

describe('arranging pages', () => {
  it('saves the arrangement as a new file beside the original, which stays as it was', async () => {
    const { folder, item } = await show(fakeDoc(4));
    await arrange();
    expect(screen.getByText('4 pages')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);
    expect(tools('Page tools')).toEqual(['Pages', 'Add pages', 'Split']);

    // Page 2 turned; page 4 deleted; page 1 moved one later.
    fireEvent.click(tile(2));
    expect(screen.getByText('1 of 4 selected')).toBeTruthy();
    expect(tools('Page tools')).toEqual([
      'Pages',
      'Rotate',
      'Split',
      'Delete',
      'Move earlier',
      'Move later',
    ]);
    press('Rotate');
    fireEvent.click(tile(2));
    fireEvent.click(tile(4));
    press('Delete');
    expect(screen.getByText('3 pages')).toBeTruthy();
    fireEvent.click(tile(1));
    press('Move later');
    expect(screen.getByRole('status').textContent).toBe('Moved');

    press('Save');
    await waitFor(async () =>
      expect(await names(folder)).toEqual(['Report (edited).pdf', 'Report.pdf']),
    );
    const [sources, pages] = engine.assemble.mock.calls[0]!;
    expect(sources).toHaveLength(1);
    expect(await (sources[0] as Blob).text()).toBe('the original');
    expect(pages).toEqual([
      { source: 0, page: 1, rotate: 90 },
      { source: 0, page: 0 },
      { source: 0, page: 2 },
    ]);
    const created = (await listChildren(folder.id))[0]!;
    expect(await bytes(created)).toBe('arranged');
    expect(await bytes(item)).toBe('the original');
    await waitFor(() => expect(location.pathname).toBe(`/open/${created.id}`));
    expect(useToast.getState().current?.message).toBe('Saved');
  });

  it('takes back the last change, and has nothing to save when all are taken back', async () => {
    await show(fakeDoc(3));
    await arrange();
    fireEvent.click(tile(1));
    press('Delete');
    expect(screen.getByText('2 pages')).toBeTruthy();

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(screen.getByText('3 pages')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Undone');
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);
  });

  it('works from the keyboard: select all, rotate, delete, undo what is left empty', async () => {
    await show(fakeDoc(3));
    await arrange();

    fireEvent.keyDown(tile(1), { key: 'r' });
    expect(tile(1).getAttribute('aria-label')).toBe('Page 1 of 3, turned 90°');
    fireEvent.keyDown(tile(1), { key: 'a', ctrlKey: true });
    expect(screen.getByText('3 of 3 selected')).toBeTruthy();
    fireEvent.keyDown(tile(1), { key: 'Delete' });
    expect(screen.getByText('No pages left.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);

    // Offered where the pages were, as well as in the top bar.
    const empty = within(screen.getByText('No pages left.').parentElement!);
    fireEvent.click(empty.getByRole('button', { name: 'Undo' }));
    expect(screen.getByText(/3 of 3 selected|3 pages/)).toBeTruthy();
  });

  it.each([
    ['protected', 'Protected'],
    ['damaged', 'Damaged'],
  ] as const)(
    'lets the changes go and turns to view only once a save says the file is %s',
    async (code, word) => {
      engine.assemble.mockRejectedValue(new PdfError(code));
      const { folder, item, view } = await show(fakeDoc(2));
      render(<ItemSheet />);
      await arrange();
      fireEvent.click(tile(1));
      press('Rotate');
      expect(menu(item).rows).not.toContain('Share');

      press('Save');
      // Said once, with why, and with no Undo for what could never be saved.
      await waitFor(() => expect(said()?.message).toBe(`${word}. Changes discarded.`));
      expect(said()!.action).toBeFalsy();
      expect(await names(folder)).toEqual(['Report.pdf']);

      // Back to reading the file as it is stored: nothing writes, and nothing is pending.
      expect(screen.queryByRole('toolbar', { name: 'Page tools' })).toBeNull();
      expect(tools()).toEqual(['Find']);
      expect(screen.getByText(`${word}. View only.`)).toBeTruthy();
      for (const name of ['Save', 'Pages', 'Undo', 'Reset']) {
        expect([name, screen.queryByRole('button', { name })]).toEqual([name, null]);
      }
      expect(screen.queryByText('Unsaved page changes')).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Find' }));
      const { rows, text } = menu(item);
      expect(rows).toEqual(expect.arrayContaining(HANDS_ON));
      expect(text).not.toContain('Save page changes');

      // Nor is anything more said of them on the way out.
      view.unmount();
      await settle();
      expect(said()!.message).toBe(`${word}. Changes discarded.`);
    },
  );

  it('keeps the changes, and Save, after a failure that may pass', async () => {
    engine.assemble.mockRejectedValue(new Error('disk'));
    const { item } = await show(fakeDoc(2));
    render(<ItemSheet />);
    await arrange();
    fireEvent.click(tile(1));
    press('Rotate');

    press('Save');
    await screen.findByText('Could not save. Try again.');
    expect(said()?.message ?? '').not.toContain('Changes discarded');
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', false);
    expect(tools('Page tools')).toContain('Rotate');
    expect(menu(item).rows).not.toContain('Share');
  });

  it('does not take another file\u2019s damage for its own', async () => {
    const { folder } = await show(fakeDoc(2));
    await createItem({
      kind: 'pdf',
      name: 'Other.pdf',
      parentId: folder.id,
      blob: new Blob(['another file']),
    });
    engine.info.mockResolvedValue(fakeDoc(1).info);
    await arrange();
    press('Add pages');
    fireEvent.click(await screen.findByRole('button', { name: /Other\.pdf/, hidden: true }));
    await screen.findByText('1 of 3 selected');

    // The two together are turned down; this one alone is written.
    const damaged = new PdfError('damaged');
    engine.assemble.mockImplementation(async (blobs: Blob[]) => {
      if (blobs.length > 1) throw damaged;
      return new Blob(['its own']);
    });
    press('Save');
    await screen.findByText(`${damaged.message}.`);
    expect(said()?.message ?? '').not.toContain('Changes discarded');
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', false);
    expect(tools('Page tools')).toContain('Rotate');

    // Turned down alone as well, it is this file after all.
    engine.assemble.mockRejectedValue(damaged);
    press('Save');
    await waitFor(() => expect(said()?.message).toBe('Damaged. Changes discarded.'));
    expect(tools()).toEqual(['Find']);
  });

  it('leaves arranging when a split says the file cannot be written', async () => {
    engine.assemble.mockRejectedValue(new PdfError('damaged'));
    await show(fakeDoc(2));
    await arrange();
    press('Split');
    const sheet = document.querySelector<HTMLDialogElement>('dialog[aria-label="Split"]')!;
    fireEvent.click(within(sheet).getByRole('button', { name: 'Split', hidden: true }));

    // Nothing was changed, so nothing is said to be discarded.
    await waitFor(() => expect(said()?.message).toBe('Damaged. View only.'));
    expect(sheet.open).toBe(false);
    expect(screen.queryByRole('toolbar', { name: 'Page tools' })).toBeNull();
    expect(tools()).toEqual(['Find']);
  });

  it('leaves the tools alone after a failure that is not about the file', async () => {
    engine.assemble.mockRejectedValue(new PdfError('too-large'));
    await show(fakeDoc(2));
    await arrange();
    fireEvent.click(tile(1));
    press('Rotate');

    press('Save');
    await screen.findByText('PDF too large for this device.');
    // Nothing is said of the file itself, and the changes are still there to save.
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', false);
    press('Undo');
    press('Pages');
    expect(tools()).toContain('Compress');
  });

  it('writes once however Save is pressed, and holds the pages still meanwhile', async () => {
    const written = deferred<Blob>();
    engine.assemble.mockReturnValue(written.promise);
    const { folder } = await show(fakeDoc(3));
    await arrange();
    fireEvent.click(tile(1));
    press('Rotate');

    const save = screen.getByRole('button', { name: 'Save' });
    // Twice before the screen has drawn the first.
    act(() => {
      fireEvent.click(save);
      fireEvent.click(save);
    });
    expect(engine.assemble).toHaveBeenCalledTimes(1);

    for (const name of ['Rotate', 'Split', 'Delete', 'Undo']) {
      expect(screen.getByRole('button', { name }).getAttribute('aria-disabled')).toBe('true');
    }
    press('Delete');
    press('Undo');
    fireEvent.keyDown(tile(1), { key: 'Delete' });
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(screen.getByText('1 of 3 selected')).toBeTruthy();
    expect(tile(1).getAttribute('aria-label')).toBe('Page 1 of 3, turned 90°');

    await act(async () => written.resolve(new Blob(['arranged'])));
    await waitFor(async () =>
      expect(await names(folder)).toEqual(['Report (edited).pdf', 'Report.pdf']),
    );
    expect(engine.assemble).toHaveBeenCalledTimes(1);
  });

  it('offers Move earlier only when it would move something', async () => {
    await show(fakeDoc(4));
    await arrange();
    const earlier = () => screen.getByRole('button', { name: 'Move earlier' });
    fireEvent.click(tile(1));
    fireEvent.click(tile(2));
    expect(earlier().getAttribute('aria-disabled')).toBe('true');

    // Pages 1 and 3: the third comes up beside the first.
    fireEvent.click(tile(2));
    fireEvent.click(tile(3));
    expect(earlier().getAttribute('aria-disabled')).toBeNull();
    press('Move earlier');
    expect(screen.getByRole('status').textContent).toBe('Moved');
    expect([1, 2, 3, 4].map((page) => tile(page).getAttribute('aria-pressed'))).toEqual([
      'true',
      'true',
      'false',
      'false',
    ]);
    expect(earlier().getAttribute('aria-disabled')).toBe('true');
  });

  it('has the tools, the count and Save in the page as they are on the screen', async () => {
    const order = () => {
      const [bar, all, save] = [
        screen.getByRole('toolbar', { name: 'Page tools' }),
        screen.getByRole('button', { name: 'Select all' }),
        screen.getByRole('button', { name: 'Save' }),
      ];
      const precedes = (a: Element, b: Element) =>
        !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
      return [precedes(bar, all), precedes(all, save), precedes(bar, save)];
    };
    const width = vi.spyOn(window, 'matchMedia');
    const as = (matches: boolean) =>
      width.mockReturnValue({
        matches,
        addEventListener() {},
        removeEventListener() {},
      } as unknown as MediaQueryList);
    try {
      // A phone has the count in a row above the tools.
      as(false);
      const { view } = await show(fakeDoc(3));
      await arrange();
      expect(order()).toEqual([false, true, true]);
      view.unmount();

      // From `md` it stands between the tools and Save.
      as(true);
      await show(fakeDoc(3));
      await arrange();
      expect(order()).toEqual([true, true, true]);
    } finally {
      width.mockRestore();
    }
  });

  it('closes what is nearest first: the selection, then the arranging', async () => {
    await show(fakeDoc(3));
    await arrange();
    fireEvent.click(tile(2));
    // Wherever focus is.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByText('3 pages')).toBeTruthy();
    expect(screen.getByRole('toolbar', { name: 'Page tools' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('toolbar', { name: 'Page tools' })).toBeNull();
  });

  it('goes Back the same way, and out of the search before it leaves', async () => {
    await show(fakeDoc(3));
    await arrange();
    fireEvent.click(tile(2));
    act(() => void dismissTop());
    expect(screen.getByText('3 pages')).toBeTruthy();
    act(() => void dismissTop());
    expect(tools()).toEqual(VIEW_TOOLS);

    press('Find');
    act(() => void dismissTop());
    expect(screen.queryByRole('search')).toBeNull();
    // Nothing left to close: Back leaves.
    expect(dismissTop()).toBe(false);
  });

  it('keeps focus on the tool that changed the bar', async () => {
    await show(fakeDoc(3));
    await arrange();
    const tool = (bar: string, name: string) =>
      within(screen.getByRole('toolbar', { name: bar })).getByRole('button', { name });
    expect(document.activeElement).toBe(tool('Page tools', 'Pages'));
    press('Pages');
    expect(document.activeElement).toBe(tool('PDF tools', 'Pages'));

    press('Find');
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Find in document' }), {
      key: 'Escape',
    });
    expect(document.activeElement).toBe(tool('PDF tools', 'Find'));

    // With changes waiting, the way back to them is where the tool was.
    press('Pages');
    fireEvent.click(tile(1));
    press('Rotate');
    press('Pages');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Pages' }));
  });

  it('leaves arranging with Escape', async () => {
    await show(fakeDoc(2));
    await arrange();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('toolbar', { name: 'Page tools' })).toBeNull();
    expect(tools()).toContain('Pages');
  });
});

describe('unsaved page changes', () => {
  async function changed(pages = 3) {
    const shown = await show(fakeDoc(pages));
    render(<ItemSheet />);
    await arrange();
    fireEvent.click(tile(1));
    press('Delete');
    return shown;
  }

  it('leave the viewer only Find and the way back to them', async () => {
    await changed();
    press('Pages');
    expect(tools()).toEqual(['Find']);
    expect(screen.getByText('Unsaved page changes')).toBeTruthy();
    // Nothing that would work on the file as it was.
    for (const name of ['Compress', 'Resize pages', 'Save as images']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }

    press('Pages');
    expect(screen.getByRole('toolbar', { name: 'Page tools' })).toBeTruthy();
    expect(screen.getByText('2 pages')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', false);
  });

  it('keep the file\u2019s own menu from handing on the file as it was, in either mode', async () => {
    const { item } = await show(fakeDoc(3));
    render(<ItemSheet />);
    await arrange();
    const whole = menu(item);
    expect(whole.rows).toEqual(expect.arrayContaining(HANDS_ON));
    expect(whole.text).not.toContain('Save page changes');

    fireEvent.click(tile(1));
    press('Delete');
    for (const mode of ['pages', 'view']) {
      const { rows, text } = menu(item);
      expect([mode, rows]).toEqual([mode, ['Rename', 'Move', 'Pin', 'Delete']]);
      expect(text).toContain('Save page changes to share or export.');
      press('Pages');
    }
  });

  it.each([
    ['Undo', 1],
    ['Reset', 2],
  ] as const)('give everything back once %s leaves none', async (how, steps) => {
    const { item } = await show(fakeDoc(3));
    render(<ItemSheet />);
    await arrange();
    fireEvent.click(tile(1));
    for (let i = 0; i < steps; i++) press('Rotate');
    expect(menu(item).rows).not.toContain('Share');

    press(how);
    expect(menu(item).rows).toEqual(expect.arrayContaining(HANDS_ON));
    press('Pages');
    expect(tools()).toEqual(VIEW_TOOLS);
    expect(screen.queryByText('Unsaved page changes')).toBeNull();
  });

  it('give everything back once they are saved', async () => {
    const { folder, item, view } = await changed();
    press('Save');
    await waitFor(async () => expect(await names(folder)).toHaveLength(2));
    const created = (await listChildren(folder.id))[0]!;
    await waitFor(() => expect(location.pathname).toBe(`/open/${created.id}`));
    // The screen of the new file takes this one's place.
    view.unmount();
    expect(menu(created).rows).toEqual(expect.arrayContaining(HANDS_ON));
    expect(menu(item).rows).toEqual(expect.arrayContaining(HANDS_ON));
  });
});

describe('leaving', () => {
  async function turned() {
    const shown = await show(fakeDoc(3));
    await arrange();
    fireEvent.click(tile(1));
    press('Delete');
    return shown;
  }

  it('says that unsaved changes were discarded, and Undo brings them back', async () => {
    const { item, view } = await turned();
    view.unmount();
    await waitFor(() => expect(said()?.message).toBe('Edits discarded'));
    expect(said()!.action!.label).toBe('Undo');

    act(() => said()!.action!.run());
    expect(location.pathname).toBe(`/open/${item.id}`);
    render(<Screen item={item} />);
    // Where they were made, as they were, with the same step to take back.
    await waitFor(() => tile(1));
    expect(screen.getByText('2 pages')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', false);
    press('Undo');
    expect(screen.getByText('3 pages')).toBeTruthy();
  });

  it('says nothing when there was nothing unsaved', async () => {
    const { view } = await turned();
    press('Undo');
    view.unmount();
    await settle();
    expect(said()).toBeNull();
  });

  it('says only that the file was saved, after a save', async () => {
    const { view } = await turned();
    press('Save');
    await waitFor(() => expect(said()?.message).toBe('Saved'));
    view.unmount();
    await settle();
    expect(said()!.message).toBe('Saved');
  });

  it('says only that the file was saved when it is left while it saves', async () => {
    const written = deferred<Blob>();
    engine.assemble.mockReturnValue(written.promise);
    const { folder, view } = await turned();
    press('Save');
    view.unmount();
    await settle();
    expect(said()).toBeNull();

    written.resolve(new Blob(['arranged']));
    await waitFor(() => expect(said()?.message).toBe('Saved'));
    await settle();
    expect(said()!.message).toBe('Saved');
    expect(await names(folder)).toEqual(['Report (edited).pdf', 'Report.pdf']);
    // Whoever left stays where they went.
    expect(location.pathname).toBe('/');
  });

  it('says why, with no Undo, when the save it was left during is refused for good', async () => {
    const written = deferred<Blob>();
    engine.assemble.mockReturnValue(written.promise);
    const { view } = await turned();
    press('Save');
    view.unmount();
    written.reject(new PdfError('damaged'));
    await waitFor(() => expect(said()?.message).toBe('Damaged. Changes discarded.'));
    await settle();
    expect(said()).toMatchObject({ message: 'Damaged. Changes discarded.' });
    expect(said()!.action).toBeFalsy();
  });

  it('says the changes were discarded when that save fails', async () => {
    const written = deferred<Blob>();
    engine.assemble.mockReturnValue(written.promise);
    const { folder, view } = await turned();
    press('Save');
    view.unmount();
    written.reject(new Error('no room'));
    await waitFor(() => expect(said()?.message).toBe('Edits discarded'));
    expect(said()!.action!.label).toBe('Undo');
    expect(await names(folder)).toEqual(['Report.pdf']);
  });
});

describe('going to a page', () => {
  it('scrolls to the page typed, kept within the document', async () => {
    await show(fakeDoc(40));
    await screen.findByTestId('viewer');
    press(/Go to page/);
    const sheet = within(document.querySelector<HTMLElement>('dialog[open]')!);
    fireEvent.change(sheet.getByRole('textbox', { hidden: true }), { target: { value: '25' } });
    fireEvent.click(sheet.getByRole('button', { name: 'Go', hidden: true }));
    expect(viewer.goTo).toHaveBeenLastCalledWith(24);

    press(/Go to page/);
    fireEvent.change(sheet.getByRole('textbox', { hidden: true }), { target: { value: '999' } });
    fireEvent.click(sheet.getByRole('button', { name: 'Go', hidden: true }));
    expect(viewer.goTo).toHaveBeenLastCalledWith(39);
  });
});

describe('find', () => {
  const WORDS = ['An okapi here', 'nothing', 'Okapi and ÓKAPI again', 'the last okapi'];
  const status = () => within(screen.getByRole('search')).getByRole('status').textContent;
  const field = () => screen.getByRole('textbox', { name: 'Find in document' });
  const look = (query: string) => fireEvent.change(field(), { target: { value: query } });

  async function open(doc = fakeDoc(4, {}, WORDS)) {
    await show(doc);
    await screen.findByTestId('viewer');
    press('Find');
    return doc;
  }

  it('counts every match, whatever its case or accents, and steps through them round', async () => {
    await open();
    expect(status()).toBe('');
    look('okapi');
    await waitFor(() => expect(status()).toBe('1 / 4'));
    expect(screen.getByTestId('viewer').dataset.hits).toBe('on');

    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(status()).toBe('2 / 4');
    press('Next match');
    press('Next match');
    expect(status()).toBe('4 / 4');
    press('Next match');
    expect(status()).toBe('1 / 4');
    fireEvent.keyDown(field(), { key: 'Enter', shiftKey: true });
    expect(status()).toBe('4 / 4');
    press('Previous match');
    expect(status()).toBe('3 / 4');
  });

  it('starts from the page being read', async () => {
    viewer.page = 2;
    await open();
    look('okapi');
    await waitFor(() => expect(status()).toBe('2 / 4'));
  });

  it('asks for the only match again', async () => {
    await open();
    look('last');
    await waitFor(() => expect(status()).toBe('1 / 1'));
    const asked = () => Number(screen.getByTestId('viewer').dataset.asked);
    const before = asked();
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(status()).toBe('1 / 1');
    expect(asked()).toBe(before + 1);
  });

  it('says when there is none', async () => {
    await open();
    look('zebra');
    await waitFor(() => expect(status()).toBe('No matches'));
    expect(screen.getByRole('button', { name: 'Next match' }).getAttribute('aria-disabled')).toBe(
      'true',
    );
  });

  it('drops a search that another query replaced, and reads each page once', async () => {
    const doc = await open();
    look('oka');
    look('zebra');
    look('last');
    await waitFor(() => expect(status()).toBe('1 / 1'));
    expect(doc.text).toHaveBeenCalledTimes(4);

    look('okapi');
    await waitFor(() => expect(status()).toBe('1 / 4'));
    expect(doc.text).toHaveBeenCalledTimes(4);
  });

  it('closes with Escape, and Ctrl+F is the viewer’s to ask for', async () => {
    await open();
    look('okapi');
    await waitFor(() => expect(status()).toBe('1 / 4'));
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(screen.queryByRole('search')).toBeNull();
    expect(screen.getByTestId('viewer').dataset.hits).toBe('off');

    // Opened again, it starts empty.
    act(() => press('Find'));
    expect(field()).toHaveProperty('value', '');
  });

  it('is still there for a file that cannot be changed', async () => {
    await open(fakeDoc(4, { encrypted: true, readOnly: 'protected' }, WORDS));
    look('okapi');
    await waitFor(() => expect(status()).toBe('1 / 4'));
  });
});
