import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Blob as NodeBlob } from 'node:buffer';
import { useImperativeHandle, type Ref } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createItem, db, getBlob, listChildren, type Item } from '../../db';
import { useToast } from '../../ui/toast';
import type * as Engine from './engine';
import { PdfError } from './engine';
import PdfScreen from './PdfScreen';
import type { ViewerHandle } from './Viewer';

const engine = vi.hoisted(() => ({ open: vi.fn(), assemble: vi.fn(), info: vi.fn() }));
vi.mock('./engine', async (original) => ({ ...(await original<typeof Engine>()), ...engine }));
const platform = vi.hoisted(() => ({ saveFile: vi.fn(), shareFile: vi.fn(), pickFiles: vi.fn() }));
vi.mock('../../platform', () => platform);

// The pages are drawn in a real browser; here the viewer is where they would be.
const viewer = vi.hoisted(() => ({ goTo: vi.fn(), page: 0 }));
vi.mock('./Viewer', () => ({
  default: function Viewer({ ref, hits }: { ref: Ref<ViewerHandle>; hits?: unknown[] }) {
    useImperativeHandle(ref, () => ({
      goTo: viewer.goTo,
      zoomBy: () => {},
      resetZoom: () => {},
      page: () => viewer.page,
    }));
    return <div data-testid="viewer" data-hits={hits ? 'on' : 'off'} />;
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
  render(<PdfScreen item={item} />);
  return { folder, item };
}

const tools = (name = 'PDF tools') =>
  within(screen.getByRole('toolbar', { name }))
    .getAllByRole('button')
    .map((button) => button.getAttribute('aria-label'));
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const tile = (page: number) => screen.getByRole('button', { name: new RegExp(`^Page ${page}\\b`) });
const names = async (folder: Item) => (await listChildren(folder.id)).map(({ name }) => name);
const bytes = async (item: Item) => (await getBlob(item.id))!.text();
const arrange = async () => {
  await screen.findByTestId('viewer');
  press('Pages');
  await waitFor(() => tile(1));
};

describe('opening', () => {
  it('shows the tools of a file that can be changed', async () => {
    await show(fakeDoc(3));
    await screen.findByTestId('viewer');
    expect(tools()).toEqual(['Find', 'Pages', 'Compress', 'Resize pages', 'Save as images']);
    expect(screen.getByRole('button', { name: 'Page 1 of 3. Go to page' }).textContent).toBe(
      '1 / 3',
    );
  });

  it('asks for the password, says when it is wrong, and opens with the right one', async () => {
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
    render(<PdfScreen item={item} />);

    const field = await screen.findByLabelText('Password');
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
      'Delete',
      'Split',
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
    expect(tile(1).getAttribute('aria-label')).toBe('Page 1, turned 90°');
    fireEvent.keyDown(tile(1), { key: 'a', ctrlKey: true });
    expect(screen.getByText('3 of 3 selected')).toBeTruthy();
    fireEvent.keyDown(tile(1), { key: 'Delete' });
    expect(screen.getByText('No pages left.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);

    press('Undo');
    expect(screen.getByText(/3 of 3 selected|3 pages/)).toBeTruthy();
  });

  it.each([
    ['protected', 'Protected. View only.'],
    ['damaged', 'Damaged. View only.'],
  ] as const)('turns to view only once a write says the file is %s', async (code, notice) => {
    const refused = new PdfError(code);
    engine.assemble.mockRejectedValue(refused);
    const { folder } = await show(fakeDoc(2));
    await arrange();
    fireEvent.click(tile(1));
    press('Rotate');

    press('Save');
    // In the engine's own words, as one sentence.
    await screen.findByText(`${refused.message}.`);
    expect(await names(folder)).toEqual(['Report.pdf']);

    // Back to reading: nothing that writes is offered any more.
    press('Pages');
    expect(tools()).toEqual(['Find']);
    expect(screen.getByText(notice)).toBeTruthy();
  });

  it('leaves the tools alone after a failure that is not about the file', async () => {
    engine.assemble.mockRejectedValue(new PdfError('too-large'));
    await show(fakeDoc(2));
    await arrange();
    fireEvent.click(tile(1));
    press('Rotate');

    press('Save');
    await screen.findByText('PDF too large for this device.');
    press('Pages');
    expect(tools()).toContain('Compress');
  });

  it('leaves arranging with Escape', async () => {
    await show(fakeDoc(2));
    await arrange();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('toolbar', { name: 'Page tools' })).toBeNull();
    expect(tools()).toContain('Pages');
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
