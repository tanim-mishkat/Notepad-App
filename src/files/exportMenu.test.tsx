import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createItem, getItem, listChildren, type Item } from '../db';
import { ImageError } from '../editors/image/engine/types';
import { PdfError } from '../editors/pdf/engine/types';
import { useToast } from '../ui/toast';
import { exportActions } from './itemActions';
import ItemSheet from './ItemSheet';
import { setPending } from './pending';
import { openSheet, useItemSheet } from './sheetStore';
import type * as Registry from '../convert/registry';

const registry = vi.hoisted(() => ({ targetsFor: vi.fn(), convert: vi.fn() }));
const platform = vi.hoisted(() => ({ saveFile: vi.fn(), shareFile: vi.fn(), pickFiles: vi.fn() }));
vi.mock('../convert/registry', async (importOriginal) => ({
  ...(await importOriginal<typeof Registry>()),
  ...registry,
}));
vi.mock('../platform', () => platform);

const TARGETS: Record<string, string[]> = { md: ['pdf', 'docx'], docx: ['md'], heic: ['jpg'] };

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  registry.targetsFor.mockImplementation((from: string) => TARGETS[from] ?? []);
  platform.saveFile.mockResolvedValue(true);
  useToast.setState({ current: null });
  history.replaceState(null, '', '/');
});

afterEach(cleanup);

const row = (name: string) => screen.queryByRole('button', { name, hidden: true });
const press = (name: string) => fireEvent.click(row(name)!);

function menu(item: Item) {
  render(<ItemSheet />);
  act(() => {
    openSheet('actions', [item]);
  });
}

const note = () => createItem({ kind: 'note', name: 'Plan', content: '# Plan' });

async function word() {
  const folder = await createItem({ kind: 'folder', name: 'Work' });
  const blob = new Blob(['docx bytes']);
  const doc = await createItem({ kind: 'doc', name: 'Report.docx', parentId: folder.id, blob });
  return { folder, doc };
}

describe('Export', () => {
  it('lists the targets of a note and hands the result to Save', async () => {
    let finish!: (file: File) => void;
    registry.convert.mockReturnValue(new Promise<File>((resolve) => (finish = resolve)));
    menu(await note());
    expect(row('Save as note')).toBeNull();

    press('Export');
    expect(row('PDF')).not.toBeNull();
    press('PDF');
    press('PDF');
    press('Word');

    await waitFor(() => expect(row('PDF')!.getAttribute('aria-busy')).toBe('true'));
    expect((row('Word') as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect(registry.convert).toHaveBeenCalledTimes(1));
    const [file, to] = registry.convert.mock.calls[0] as [File, string];
    expect([file.name, to, await file.text()]).toEqual(['Plan.md', 'pdf', '# Plan']);

    const result = new File(['%PDF'], 'Plan.pdf');
    await act(async () => finish(result));
    expect(platform.saveFile).toHaveBeenCalledWith(result, 'Plan.pdf');
    expect(useItemSheet.getState().open).toBe(false);
  });

  it('reports a failure in one toast', async () => {
    registry.convert.mockRejectedValue(new Error('boom'));
    menu(await note());
    press('Export');
    press('PDF');

    await waitFor(() =>
      expect(useToast.getState().current?.message).toBe('Could not export this file.'),
    );
    expect(platform.saveFile).not.toHaveBeenCalled();
  });

  it('says what the image engine said when it is the one that failed', async () => {
    registry.convert.mockRejectedValue(new ImageError('unsupported'));
    menu(await createItem({ kind: 'image', name: 'scan.heic', blob: new Blob(['x']) }));
    press('Export');
    press('JPEG');

    await waitFor(() =>
      expect(useToast.getState().current?.message).toBe(
        'Image format not supported on this device.',
      ),
    );
    expect(platform.saveFile).not.toHaveBeenCalled();
  });

  it.each([
    ['pointer', () => fireEvent.pointerDown(window)],
    ['keyboard', () => fireEvent.keyDown(window, { key: 'Enter' })],
  ])('focuses the first format only when opened from the keyboard (%s)', async (by, use) => {
    const item = await note();
    use();
    menu(item);
    press('Export');

    const sheet = screen.getByRole('heading', { name: 'Export', hidden: true }).closest('dialog')!;
    const expected = by === 'keyboard' ? row('PDF') : sheet.querySelector('.sheet-body');
    await waitFor(() => expect(document.activeElement).toBe(expected));
  });

  it('lists text and Markdown for a PDF, and says when it has no text', async () => {
    registry.targetsFor.mockImplementation((from: string) => (from === 'pdf' ? ['txt', 'md'] : []));
    registry.convert.mockRejectedValue(new PdfError('no-text'));
    menu(await createItem({ kind: 'pdf', name: 'scan.pdf', blob: new Blob(['x']) }));
    press('Export');
    expect(row('Text')).toBeTruthy();
    expect(row('Markdown')).toBeTruthy();

    press('Text');
    await waitFor(() =>
      expect(useToast.getState().current?.message).toBe('This PDF has no text to copy.'),
    );
    expect(platform.saveFile).not.toHaveBeenCalled();
  });

  it('offers Export instead of Save copy for a note', async () => {
    menu(await note());

    expect(row('Share')).not.toBeNull();
    expect(row('Save copy')).toBeNull();
  });

  it('is absent when nothing can be made from the item', async () => {
    const blob = new Blob(['x']);
    menu(await createItem({ kind: 'file', name: 'data.bin', blob }));

    expect(row('Save copy')).not.toBeNull();
    expect(row('Export')).toBeNull();
    expect(row('Save as note')).toBeNull();
  });
});

describe('a file with changes not yet saved on its screen', () => {
  const HANDS_ON = ['Duplicate', 'Share', 'Save copy', 'Export', 'Save as note'];

  it('is not handed on as it is stored, and says why', async () => {
    const { doc } = await word();
    setPending(doc.id, 'Save page changes to share or export.');
    menu(doc);
    for (const name of HANDS_ON) expect([name, row(name)]).toEqual([name, null]);
    for (const name of ['Rename', 'Move', 'Pin', 'Delete']) expect(row(name)).not.toBeNull();
    expect(screen.getByText('Save page changes to share or export.')).toBeTruthy();
    // Nor by the formats it could be exported as.
    expect(exportActions(doc, true)).toEqual([]);
    expect(exportActions(doc).map(({ label }) => label)).toEqual(['Markdown']);

    act(() => setPending(doc.id, undefined));
    for (const name of HANDS_ON) expect(row(name)).not.toBeNull();
    expect(screen.queryByText(/Save page changes/)).toBeNull();
  });

  it('leaves every other file as it was', async () => {
    const { doc } = await word();
    setPending('another', 'Save page changes to share or export.');
    menu(doc);
    for (const name of HANDS_ON) expect(row(name)).not.toBeNull();
    setPending('another', undefined);
  });
});

describe('Save as note', () => {
  it('adds a note beside the file, opens it and leaves the file alone', async () => {
    registry.convert.mockResolvedValue(new File(['# Report'], 'Report.md'));
    const { folder, doc } = await word();
    menu(doc);
    press('Save as note');

    await waitFor(() => expect(location.pathname).toMatch(/^\/open\//));
    const created = (await getItem(location.pathname.split('/')[2]!))!;
    expect(created).toMatchObject({
      kind: 'note',
      name: 'Report',
      parentId: folder.id,
      content: '# Report',
    });
    expect(await listChildren(folder.id)).toHaveLength(2);
    expect(await getItem(doc.id)).toEqual(doc);
  });
});
