import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Blob as NodeBlob } from 'node:buffer';
import { useState } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createItem, db, getBlob, getItem, listChildren, type Item } from '../../db';
import type * as Db from '../../db';
import { TopBarSlot } from '../../ui/topBarSlot';
import { useToast } from '../../ui/toast';
import type * as Engine from './engine';
import { ImageError, outputSize, type Edits } from './engine';
import ImageScreen from './ImageScreen';

const engine = vi.hoisted(() => ({
  probe: vi.fn(),
  processImage: vi.fn(),
  supportedOutputs: vi.fn(),
}));
vi.mock('./engine', async (original) => ({ ...(await original<typeof Engine>()), ...engine }));
const platform = vi.hoisted(() => ({ saveFile: vi.fn(), shareFile: vi.fn(), pickFiles: vi.fn() }));
vi.mock('../../platform', () => platform);
const store = vi.hoisted(() => ({ createItem: vi.fn(), real: undefined as unknown }));
vi.mock('../../db', async (original) => {
  const real = await original<typeof Db>();
  store.real = real.createItem;
  return { ...real, createItem: store.createItem };
});

const SOURCE = { width: 400, height: 300 };
const size = (edits: Edits) => {
  const { width, height } = outputSize(SOURCE, edits);
  return `${width} × ${height}`;
};
const made = (text = 'result', more = {}) => ({
  blob: new Blob([text], { type: 'image/jpeg' }),
  width: 400,
  height: 300,
  scaled: false,
  ...more,
});
const never = () => new Promise<never>(() => {});

beforeAll(() => {
  // jsdom's Blob cannot be stored in fake-indexeddb; Node's can.
  vi.stubGlobal('Blob', NodeBlob);
  // A stage with a size, which jsdom does not lay out.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      report: () => void;
      constructor(report: () => void) {
        this.report = report;
      }
      observe() {
        this.report();
      }
      disconnect() {}
    },
  );
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get: () => 390,
  });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get: () => 600,
  });
  URL.createObjectURL = vi.fn(() => 'blob:picture');
  URL.revokeObjectURL = vi.fn();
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
  store.createItem.mockImplementation(store.real as typeof createItem);
  engine.probe.mockResolvedValue({ ...SOURCE, format: 'jpeg', animated: false });
  engine.supportedOutputs.mockResolvedValue(['jpeg', 'png', 'webp', 'avif']);
  engine.processImage.mockImplementation(async () => made());
  platform.saveFile.mockResolvedValue(true);
  platform.shareFile.mockResolvedValue('shared');
  useToast.setState({ current: null });
  history.replaceState(null, '', '/');
  await Promise.all(db.tables.map((table) => table.clear()));
});

afterEach(cleanup);

function Host({ item }: { item: Item }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <>
      <div ref={setSlot} />
      <TopBarSlot value={slot}>
        <ImageScreen item={item} />
      </TopBarSlot>
    </>
  );
}

async function openImage(name = 'photo.jpg') {
  const folder = await createItem({ kind: 'folder', name: 'Trip' });
  const blob = new Blob(['original bytes'], { type: 'image/jpeg' });
  const item = await createItem({ kind: 'image', name, parentId: folder.id, blob });
  const view = render(<Host item={item} />);
  return { folder, item, ...view };
}

const button = (name: string) => screen.getByRole('button', { name, hidden: true });
const press = (name: string) => fireEvent.click(button(name));
/** The Save beside the tools, which opens the sheet that has its own. */
const pressSave = () =>
  fireEvent.click(
    within(screen.getByRole('toolbar', { hidden: true }).parentElement!).getByRole('button', {
      name: 'Save',
      hidden: true,
    }),
  );
const choose = (name: string) => fireEvent.click(screen.getByRole('radio', { name, hidden: true }));
const tools = () => screen.findByRole('toolbar', { name: 'Image tools' });
const sheet = () => within(document.querySelector<HTMLElement>('dialog[open]')!);
const lastOutput = () => engine.processImage.mock.calls.at(-1)!.slice(1, 3);
const settled = { timeout: 3000 };

describe('the picture and its tools', () => {
  it('shows the size the engine would make after every change', async () => {
    await openImage();
    await tools();
    expect(screen.getByText(size({}))).toBeDefined();
    expect(screen.getByText(/14 B/)).toBeDefined();

    press('Rotate');
    expect(screen.getByText(size({ rotate: 90 }))).toBeDefined();
    expect(screen.getByText('300 × 400')).toBeDefined();
    // The preview has the shape of the result, and is never drawn larger than the file.
    const frame = screen.getByRole('img', { name: 'photo.jpg' }).parentElement!.parentElement!;
    expect(frame.parentElement!.style.cssText).toBe('width: 300px; height: 400px;');

    press('Crop');
    choose('1:1');
    // Seen while it is still being cropped.
    expect(screen.getByText('300 × 300')).toBeDefined();
    press('Done');
    const cropped: Edits = { crop: { x: 50, y: 0, width: 300, height: 300 }, rotate: 90 };
    expect(screen.getByText(size(cropped))).toBeDefined();

    press('Resize');
    choose('50%');
    fireEvent.click(sheet().getByRole('button', { name: 'Done' }));
    expect(
      screen.getByText(size({ ...cropped, resize: { width: 150, height: 150 } })),
    ).toBeDefined();

    press('Undo');
    expect(screen.getByText('300 × 300')).toBeDefined();
    press('Reset');
    expect(screen.getByText('400 × 300')).toBeDefined();
    press('Undo');
    expect(screen.getByText('300 × 300')).toBeDefined();
  });

  it('crops from the keyboard and gives the crop up on Cancel', async () => {
    await openImage();
    await tools();
    press('Crop');
    expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Crop area' }));

    fireEvent.keyDown(button('Left edge'), { key: 'ArrowRight' });
    expect(screen.getByText('396 × 300')).toBeDefined();
    fireEvent.keyDown(button('Left edge'), { key: 'ArrowRight', shiftKey: true });
    expect(screen.getByText('395 × 300')).toBeDefined();
    press('Cancel');
    expect(screen.getByText('400 × 300', { exact: false })).toBeDefined();
    expect(document.activeElement).toBe(button('Crop'));

    press('Crop');
    fireEvent.keyDown(button('Bottom edge'), { key: 'ArrowUp' });
    press('Done');
    expect(screen.getByText('400 × 296')).toBeDefined();
    expect((button('Undo') as HTMLButtonElement).getAttribute('aria-disabled')).toBeNull();
  });

  it('says each step, the same one twice too, and undoes with Ctrl+Z', async () => {
    await openImage();
    await tools();
    const said = () => screen.getByRole('status').textContent;
    press('Rotate');
    expect(said()).toBe('Rotated');
    press('Rotate');
    expect(said()).toBe('Rotated\u00a0');

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect([said(), screen.getByText('300 × 400')]).toEqual(['Undone', expect.anything()]);
    fireEvent.keyDown(window, { key: 'Z', metaKey: true });
    expect(said()).toBe('Undone\u00a0');
    expect(screen.getByText(/400 × 300/)).toBeDefined();
    // Nothing left to undo, nothing said.
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(said()).toBe('Undone\u00a0');
    expect(button('Undo').getAttribute('aria-disabled')).toBe('true');
  });

  it('names its ratios for a portrait once the picture is turned', async () => {
    await openImage();
    await tools();
    press('Rotate');
    press('Crop');
    expect(screen.getAllByRole('radio').map((radio) => radio.textContent)).toEqual([
      'Free',
      'Original',
      '1:1',
      '3:4',
      '9:16',
    ]);
  });

  it('keeps the shape while a size is typed, until it is unlocked', async () => {
    await openImage();
    await tools();
    press('Resize');
    const width = sheet().getByRole('textbox', { name: 'Width' }) as HTMLInputElement;
    const height = sheet().getByRole('textbox', { name: 'Height' }) as HTMLInputElement;
    expect([width.value, height.value]).toEqual(['400', '300']);

    fireEvent.change(width, { target: { value: '200' } });
    expect(height.value).toBe('150');
    fireEvent.change(height, { target: { value: '30x' } });
    expect([width.value, height.value]).toEqual(['40', '30']);

    fireEvent.change(width, { target: { value: '' } });
    expect((sheet().getByRole('button', { name: 'Done' }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    fireEvent.click(sheet().getByRole('button', { name: 'Lock ratio' }));
    fireEvent.change(width, { target: { value: '100' } });
    expect(height.value).toBe('30');
    fireEvent.click(sheet().getByRole('button', { name: 'Done' }));
    expect(screen.getByText('100 × 30')).toBeDefined();
  });

  it('frees the picture when it goes', async () => {
    const { unmount } = await openImage();
    await tools();
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:picture');
  });
});

describe('the output sheet', () => {
  it('sends the edits and the chosen options to the engine, as they are', async () => {
    const { item } = await openImage();
    await tools();
    press('Rotate');
    pressSave();

    await waitFor(() => expect(engine.processImage).toHaveBeenCalledTimes(1));
    const [blob, edits, output, signal] = engine.processImage.mock.calls[0]!;
    expect(await (blob as Blob).text()).toBe('original bytes');
    expect([edits, output]).toEqual([{ rotate: 90 }, { format: 'jpeg', quality: 0.82 }]);
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(item.size).toBe(14);

    choose('PNG');
    await waitFor(() => expect(lastOutput()).toEqual([{ rotate: 90 }, { format: 'png' }]), settled);
    choose('500 KB');
    await waitFor(
      () => expect(lastOutput()[1]).toEqual({ format: 'png', maxBytes: 500_000 }),
      settled,
    );
    choose('WebP');
    await waitFor(
      () => expect(lastOutput()[1]).toEqual({ format: 'webp', maxBytes: 500_000 }),
      settled,
    );
    choose('None');
    fireEvent.change(sheet().getByRole('slider', { name: 'Quality' }), { target: { value: '60' } });
    await waitFor(() => expect(lastOutput()[1]).toEqual({ format: 'webp', quality: 0.6 }), settled);

    choose('Custom');
    const calls = engine.processImage.mock.calls.length;
    fireEvent.change(sheet().getByRole('textbox', { name: 'Limit in kilobytes' }), {
      target: { value: '350' },
    });
    await waitFor(
      () => expect(lastOutput()[1]).toEqual({ format: 'webp', maxBytes: 350_000 }),
      settled,
    );
    // Nothing ran while the custom limit was empty.
    expect(engine.processImage).toHaveBeenCalledTimes(calls + 1);
  });

  it('offers only the formats this device writes, starting from the picture', async () => {
    engine.supportedOutputs.mockResolvedValue(['jpeg', 'png']);
    engine.probe.mockResolvedValue({ ...SOURCE, format: 'gif', animated: true });
    await openImage('clip.gif');
    await tools();
    pressSave();

    await waitFor(() => expect(lastOutput()[1]).toEqual({ format: 'png' }));
    expect(
      sheet()
        .getAllByRole('radio')
        .map((radio) => radio.textContent),
    ).toContain('PNG');
    expect(sheet().queryByRole('radio', { name: 'WebP' })).toBeNull();
    expect(sheet().getByText('Only the first frame is kept.')).toBeDefined();
    expect((sheet().getByRole('slider') as HTMLInputElement).disabled).toBe(true);
  });

  it('aborts the estimate a newer choice replaces, and the last one on closing', async () => {
    engine.processImage.mockImplementation(never);
    const { unmount } = await openImage();
    await tools();
    pressSave();
    await waitFor(() => expect(engine.processImage).toHaveBeenCalledTimes(1));
    const first = engine.processImage.mock.calls[0]![3] as AbortSignal;
    expect(first.aborted).toBe(false);
    expect(sheet().getByRole('img', { name: 'Working' })).toBeDefined();

    choose('WebP');
    expect(first.aborted).toBe(true);
    await waitFor(() => expect(engine.processImage).toHaveBeenCalledTimes(2), settled);
    const second = engine.processImage.mock.calls[1]![3] as AbortSignal;
    expect(second.aborted).toBe(false);

    // A choice made again before the engine started never reaches it.
    choose('AVIF');
    choose('PNG');
    await waitFor(() => expect(lastOutput()[1]).toEqual({ format: 'png' }), settled);
    expect(engine.processImage).toHaveBeenCalledTimes(3);
    expect(second.aborted).toBe(true);

    const third = engine.processImage.mock.calls[2]![3] as AbortSignal;
    unmount();
    expect(third.aborted).toBe(true);
  });

  it('shows the result next to the original, and what a limit did to it', async () => {
    engine.processImage.mockImplementation(async (_blob, _edits, output) =>
      made('x'.repeat(output.maxBytes ? 2048 : 600), {
        width: output.maxBytes ? 200 : 400,
        height: output.maxBytes ? 150 : 300,
        scaled: !!output.maxBytes,
        quality: 0.55,
      }),
    );
    await openImage();
    await tools();
    pressSave();

    const status = () => sheet().getByRole('status');
    await waitFor(() => expect(status().textContent).toContain('600 B'));
    expect(status().textContent).toMatch(/^14 B\s*to\s*600 B\s*400 × 300$/);

    choose('200 KB');
    await waitFor(() => expect(status().textContent).toContain('2 KB'), settled);
    expect(status().textContent).toContain('400 × 300to200 × 150');
    expect(sheet().getByText('Made smaller to fit.')).toBeDefined();
    // The quality the engine settled on.
    expect(sheet().getByText('55')).toBeDefined();

    choose('Custom');
    fireEvent.change(sheet().getByRole('textbox', { name: 'Limit in kilobytes' }), {
      target: { value: '1' },
    });
    await waitFor(() => expect(sheet().getByText('Cannot get under 1 KB.')).toBeDefined(), settled);
  });

  it('saves a new file beside the original and never touches the original', async () => {
    const { folder, item } = await openImage('photo.png');
    await tools();
    press('Flip horizontal');
    pressSave();
    await waitFor(() => expect(sheet().getByRole('status').textContent).toContain('6 B'));
    fireEvent.click(sheet().getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(location.pathname).toMatch(/^\/open\//));
    const created = (await getItem(location.pathname.split('/')[2]!))!;
    expect(created).toMatchObject({
      kind: 'image',
      name: 'photo (edited).jpg',
      parentId: folder.id,
      mime: 'image/jpeg',
      size: 6,
    });
    expect(await (await getBlob(created.id))!.text()).toBe('result');
    expect(useToast.getState().current?.message).toBe('Saved');
    // One encode: what was shown is what was saved.
    expect(engine.processImage).toHaveBeenCalledTimes(1);

    expect(await getItem(item.id)).toEqual(item);
    expect(await (await getBlob(item.id))!.text()).toBe('original bytes');
    expect((await listChildren(folder.id)).map(({ name }) => name)).toEqual([
      'photo (edited).jpg',
      'photo.png',
    ]);
  });

  it('waits for a running estimate instead of encoding twice', async () => {
    let finish!: (result: ReturnType<typeof made>) => void;
    engine.processImage.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await openImage();
    await tools();
    pressSave();
    await waitFor(() => expect(engine.processImage).toHaveBeenCalledTimes(1));
    const save = sheet().getByRole('button', { name: 'Save' });
    fireEvent.click(save);
    fireEvent.click(save);
    expect(save.getAttribute('aria-busy')).toBe('true');

    await act(async () => finish(made('late')));
    await waitFor(() => expect(location.pathname).toMatch(/^\/open\//));
    expect(engine.processImage).toHaveBeenCalledTimes(1);
    expect(store.createItem).toHaveBeenCalledTimes(3);
  });

  it('exports and shares the result under the name of the copy', async () => {
    await openImage('photo.heic');
    await tools();
    pressSave();
    await waitFor(() => expect(sheet().getByRole('status').textContent).toContain('6 B'));

    fireEvent.click(sheet().getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(platform.saveFile).toHaveBeenCalledTimes(1));
    const [blob, name] = platform.saveFile.mock.calls[0]!;
    expect([await (blob as Blob).text(), name]).toEqual(['result', 'photo (edited).jpg']);
    await waitFor(() => expect(useToast.getState().current?.message).toBe('Saved'));
    expect(document.querySelector('dialog[open]')).toBeNull();

    pressSave();
    fireEvent.click(sheet().getByRole('button', { name: 'Share' }));
    await waitFor(() => expect(platform.shareFile).toHaveBeenCalledTimes(1));
    expect(platform.shareFile.mock.calls[0]![1]).toBe('photo (edited).jpg');
    // Nothing was added to the app.
    expect(location.pathname).toBe('/');
  });

  it('says why an estimate failed and offers nothing to save', async () => {
    engine.processImage.mockRejectedValue(new ImageError('too-large'));
    await openImage();
    await tools();
    pressSave();

    await waitFor(() =>
      expect(sheet().getByRole('status').textContent).toBe(
        'Image too large for this device. Set a limit or resize it.',
      ),
    );
    for (const name of ['Save', 'Export', 'Share']) {
      expect((sheet().getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true);
    }
    engine.processImage.mockRejectedValue(new ImageError('format-limit'));
    choose('WebP');
    await waitFor(
      () =>
        expect(sheet().getByRole('status').textContent).toBe(
          'Image too large for this format. Pick another format or set a limit.',
        ),
      settled,
    );
    // A limit lets the engine make it smaller, so it tries again.
    engine.processImage.mockResolvedValue(made());
    choose('1 MB');
    await waitFor(
      () =>
        expect((sheet().getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(
          false,
        ),
      settled,
    );
  });

  it.each([
    [
      new DOMException('full', 'QuotaExceededError'),
      'Storage is full. Delete some files and try again.',
    ],
    [new Error('boom'), 'Could not save. Try again.'],
  ])('stays open and says so when saving fails (%s)', async (error, message) => {
    const { folder } = await openImage();
    await tools();
    pressSave();
    await waitFor(() => expect(sheet().getByRole('status').textContent).toContain('6 B'));
    store.createItem.mockRejectedValueOnce(error);
    fireEvent.click(sheet().getByRole('button', { name: 'Save' }));

    expect((await sheet().findByRole('alert')).textContent).toBe(message);
    expect(location.pathname).toBe('/');
    expect(await listChildren(folder.id)).toHaveLength(1);

    // The same result saves on the next try.
    fireEvent.click(sheet().getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(location.pathname).toMatch(/^\/open\//));
    expect(engine.processImage).toHaveBeenCalledTimes(1);
  });
});

describe('a picture that cannot be shown', () => {
  it.each([
    ['unsupported', 'Image format not supported on this device.'],
    ['unreadable', 'Could not read this image.'],
    ['too-large', 'Image too large for this device.'],
  ] as const)('says why (%s) and still lets the original out', async (code, message) => {
    engine.probe.mockRejectedValue(new ImageError(code));
    await openImage('scan.heic');

    expect((await screen.findByRole('alert')).textContent).toBe(message);
    expect(screen.queryByRole('toolbar')).toBeNull();
    press('Save copy');
    await waitFor(() => expect(platform.saveFile).toHaveBeenCalledTimes(1));
    const [blob, name] = platform.saveFile.mock.calls[0]!;
    expect([await (blob as Blob).text(), name]).toEqual(['original bytes', 'scan.heic']);
  });

  it('says so when the browser gives up on a picture it had measured', async () => {
    await openImage();
    await tools();
    fireEvent.error(screen.getByRole('img', { name: 'photo.jpg' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Could not read this image.');
  });

  it('shows the file as it is when it has no bytes', async () => {
    const item = await createItem({ kind: 'image', name: 'empty.png' });
    render(<Host item={item} />);
    expect(await screen.findByText('No preview yet.')).toBeDefined();
    expect(engine.probe).not.toHaveBeenCalled();
  });
});
