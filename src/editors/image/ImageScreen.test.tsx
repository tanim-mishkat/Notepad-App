import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Blob as NodeBlob } from 'node:buffer';
import { useState } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createItem, db, getBlob, getItem, listChildren, trashItems, type Item } from '../../db';
import type * as Db from '../../db';
import { TopBarSlot } from '../../ui/topBarSlot';
import { useToast } from '../../ui/toast';
import type * as Engine from './engine';
import { ImageError, outputSize, type Edits } from './engine';
import ImageScreen from './ImageScreen';
import { wantedDraft } from './drafts';
import { wholeNumber } from './output';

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
  history.replaceState(null, '', '/');
  await Promise.all(db.tables.map((table) => table.clear()));
  // After whatever the screen of the test before said on its way out.
  await new Promise((resolve) => setTimeout(resolve, 0));
  useToast.setState({ current: null });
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
    const picture = screen.getByRole('img', { name: 'photo.jpg' });
    expect(picture.parentElement!.parentElement!.style.cssText).toBe(
      'width: 300px; height: 400px;',
    );
    // Laid out at its own size and moved by one transform, the engine's mapping.
    expect([picture.style.width, picture.style.height]).toEqual(['400px', '300px']);
    expect(picture.style.transform).toBe('matrix(0, 1, -1, 0, 300, 0)');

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

  it('offers Reset only while there is something to reset', async () => {
    await openImage();
    await tools();
    const said = () => screen.getByRole('status').textContent;
    for (let turn = 0; turn < 3; turn++) press('Rotate');
    expect(button('Reset')).toBeDefined();
    press('Rotate');
    // Round once: the picture is itself, with four steps to undo and nothing to reset.
    expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull();
    expect(screen.getByText(/14 B/)).toBeDefined();
    expect(button('Undo').getAttribute('aria-disabled')).toBeNull();

    // A crop of the whole picture is not a step, and is not said to be one.
    press('Crop');
    press('Done');
    expect(said()).toBe('Rotated, 400 × 300');
  });

  it('follows one finger, and lets go when the system takes the touch away', async () => {
    await openImage();
    await tools();
    press('Crop');
    const area = screen.getByRole('group', { name: 'Crop area' });
    const said = () => screen.getByRole('status').textContent;
    // 50 of the picture's pixels, as far as they are on a stage 342 wide.
    const fifty = (50 * 342) / 400;
    fireEvent.pointerDown(button('Right edge'), { pointerId: 1, clientX: 300, clientY: 100 });
    fireEvent.pointerMove(area, { pointerId: 1, clientX: 300 - fifty, clientY: 100 });
    expect(screen.getByText('350 × 300')).toBeDefined();

    // A second finger neither moves the crop nor starts a drag of its own.
    fireEvent.pointerMove(area, { pointerId: 2, clientX: 0, clientY: 0 });
    fireEvent.pointerDown(button('Bottom edge'), { pointerId: 2, clientX: 100, clientY: 300 });
    fireEvent.pointerMove(area, { pointerId: 2, clientX: 100, clientY: 30 });
    fireEvent.pointerUp(area, { pointerId: 2 });
    expect(screen.getByText('350 × 300')).toBeDefined();
    // Nothing is said while it moves, only where it ends.
    expect(said()).toBe('');

    fireEvent.pointerCancel(area, { pointerId: 1 });
    expect(said()).toBe('Crop 350 × 300');
    fireEvent.pointerMove(area, { pointerId: 1, clientX: 0, clientY: 100 });
    expect(screen.getByText('350 × 300')).toBeDefined();

    // Losing the capture ends a drag as well.
    fireEvent.pointerDown(button('Right edge'), { pointerId: 3, clientX: 300, clientY: 100 });
    fireEvent.pointerMove(area, { pointerId: 3, clientX: 300 - fifty, clientY: 100 });
    fireEvent.lostPointerCapture(area, { pointerId: 3 });
    fireEvent.pointerMove(area, { pointerId: 3, clientX: 0, clientY: 100 });
    expect(screen.getByText('300 × 300')).toBeDefined();
    expect(said()).toBe('Crop 300 × 300');
  });

  it('crops from the keyboard and gives the crop up on Cancel', async () => {
    await openImage();
    await tools();
    press('Crop');
    expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Crop area' }));

    fireEvent.keyDown(button('Left edge'), { key: 'ArrowRight' });
    expect(screen.getByText('396 × 300')).toBeDefined();
    fireEvent.keyUp(button('Left edge'), { key: 'ArrowRight' });
    expect(screen.getByRole('status').textContent).toBe('Crop 396 × 300');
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
    // The size is said with the step that changed it, not on its own.
    press('Rotate');
    expect(said()).toBe('Rotated, 300 × 400');
    expect(screen.getByText('300 × 400').closest('[aria-live]')).toBeNull();
    press('Flip horizontal');
    expect(said()).toBe('Flipped');
    press('Flip horizontal');
    expect(said()).toBe('Flipped\u00a0');

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(said()).toBe('Undone');
    fireEvent.keyDown(window, { key: 'Z', metaKey: true });
    expect(said()).toBe('Undone\u00a0');
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(said()).toBe('Undone, 400 × 300');
    expect(screen.getByText('400 × 300')).toBeDefined();
    // Nothing left to undo, nothing said.
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(said()).toBe('Undone, 400 × 300');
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

  it('opens locked again after a plain scale, whatever the rounding, and unlocked after a stretch', async () => {
    engine.probe.mockResolvedValue({ width: 406, height: 421, format: 'jpeg', animated: false });
    await openImage();
    await tools();
    const lock = () => sheet().getByRole('button', { name: 'Lock ratio' }).ariaPressed;
    const fields = () =>
      ['Width', 'Height'].map(
        (name) => (sheet().getByRole('textbox', { name }) as HTMLInputElement).value,
      );

    press('Resize');
    choose('25%');
    fireEvent.click(sheet().getByRole('button', { name: 'Done' }));
    expect(screen.getByText('102 × 105')).toBeDefined();
    press('Resize');
    expect([lock(), fields()]).toEqual(['true', ['102', '105']]);
    expect(sheet().getByRole('radio', { name: '25%' }).ariaChecked).toBe('true');

    // Done with nothing changed is not a step.
    fireEvent.click(sheet().getByRole('button', { name: 'Done' }));
    press('Undo');
    expect(screen.getByText('406 × 421')).toBeDefined();

    press('Resize');
    fireEvent.click(sheet().getByRole('button', { name: 'Lock ratio' }));
    fireEvent.change(sheet().getByRole('textbox', { name: 'Height' }), {
      target: { value: '99,5' },
    });
    expect(fields()).toEqual(['406', '99']);
    fireEvent.click(sheet().getByRole('button', { name: 'Done' }));
    press('Resize');
    expect([lock(), fields()]).toEqual(['false', ['406', '99']]);
  });

  it('reads a pasted number whole', () => {
    expect(
      [
        '12,000',
        '12.000',
        '12 000 px',
        '100.5',
        '99,5',
        '1,234.56',
        '1.234,56',
        '123456',
        'abc',
      ].map(wholeNumber),
    ).toEqual(['12000', '12000', '12000', '100', '99', '1234', '1234', '12345', '']);
  });

  it('says when edits are left behind, and brings them back on Undo', async () => {
    const first = await openImage();
    await tools();
    press('Rotate');
    press('Flip vertical');
    first.unmount();

    await waitFor(() => expect(useToast.getState().current?.message).toBe('Edits discarded'));
    const { action } = useToast.getState().current!;
    expect(action!.label).toBe('Undo');
    act(() => action!.run());
    expect(location.pathname).toBe(`/open/${first.item.id}`);
    // Inside the app still: Back leads out of the picture, not out of the app.
    expect(history.state).toEqual({ inApp: true });

    useToast.setState({ current: null });
    const again = render(<Host item={first.item} />);
    await tools();
    expect(screen.getByText('300 × 400')).toBeDefined();
    expect(screen.getByRole('img', { name: 'photo.jpg' }).style.transform).toBe(
      'matrix(0, -1, -1, 0, 300, 400)',
    );
    // The steps came back with it.
    press('Undo');
    press('Undo');
    expect(screen.getByText('400 × 300')).toBeDefined();
    again.unmount();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(useToast.getState().current).toBeNull();

    // Opened again without Undo, it is the picture as it is.
    render(<Host item={first.item} />);
    await tools();
    expect(screen.getByText(/14 B/)).toBeDefined();
  });

  it('keeps quiet when nothing is lost: no edits, a reset, or a picture that was deleted', async () => {
    const quiet = async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(useToast.getState().current).toBeNull();
    };
    const plain = await openImage();
    await tools();
    plain.unmount();
    await quiet();

    const reset = await openImage();
    await tools();
    press('Rotate');
    press('Rotate');
    press('Reset');
    reset.unmount();
    await quiet();

    const gone = await openImage();
    await tools();
    press('Rotate');
    await trashItems([gone.item.id]);
    gone.unmount();
    await quiet();

    // Deleted from its own page, where its edits could not come back either.
    const here = await openImage();
    history.replaceState(null, '', `/open/${here.item.id}`);
    await tools();
    press('Rotate');
    await trashItems([here.item.id]);
    here.unmount();
    await quiet();
  });

  it('counts a crop still being made as made, and brings it back applied', async () => {
    const first = await openImage();
    await tools();
    press('Crop');
    // Opened and left as it is, a crop is no edit.
    first.unmount();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(useToast.getState().current).toBeNull();

    const second = render(<Host item={first.item} />);
    await tools();
    press('Crop');
    fireEvent.keyDown(button('Left edge'), { key: 'ArrowRight' });
    expect(screen.getByText('396 × 300')).toBeDefined();
    second.unmount();
    await waitFor(() => expect(useToast.getState().current?.message).toBe('Edits discarded'));
    act(() => useToast.getState().current!.action!.run());

    render(<Host item={first.item} />);
    await tools();
    expect(screen.getByText('396 × 300')).toBeDefined();
    // Applied, as one step that can be taken back.
    expect(screen.queryByRole('group', { name: 'Crop area' })).toBeNull();
    press('Undo');
    expect(screen.getByText('400 × 300')).toBeDefined();
  });

  it('offers no Undo where there is nothing to go back to', async () => {
    // The picture breaks under its edits, on its own page.
    const broken = await openImage();
    history.replaceState(null, '', `/open/${broken.item.id}`);
    await tools();
    press('Rotate');
    fireEvent.error(screen.getByRole('img', { name: 'photo.jpg' }));
    await screen.findByRole('alert');
    await waitFor(() => expect(useToast.getState().current?.message).toBe('Edits discarded'));
    expect(useToast.getState().current!.action).toBeUndefined();
    expect(wantedDraft(broken.item.id, SOURCE, { size: 14, type: 'image/jpeg' })).toBeUndefined();
    broken.unmount();

    // Deleted between leaving and Undo: the edits do not wait for it to come back.
    history.replaceState(null, '', '/');
    const gone = await openImage();
    await tools();
    press('Rotate');
    gone.unmount();
    await waitFor(() => expect(useToast.getState().current?.action).toBeDefined());
    await trashItems([gone.item.id]);
    act(() => useToast.getState().current!.action!.run());
    await waitFor(() =>
      expect(wantedDraft(gone.item.id, SOURCE, { size: 14, type: 'image/jpeg' })).toBeUndefined(),
    );
  });

  it('brings edits back only to the bytes they were made on', async () => {
    const first = await openImage();
    await tools();
    press('Rotate');
    first.unmount();
    await waitFor(() => expect(useToast.getState().current?.action).toBeDefined());
    act(() => useToast.getState().current!.action!.run());
    expect(wantedDraft(first.item.id, SOURCE, { size: 14, type: 'image/jpeg' })).toBeDefined();
    expect(wantedDraft(first.item.id, SOURCE, { size: 15, type: 'image/jpeg' })).toBeUndefined();
    expect(
      wantedDraft(first.item.id, { width: 300, height: 400 }, { size: 14, type: 'image/jpeg' }),
    ).toBeUndefined();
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

  it('aborts the estimate when the sheet is closed, and makes it again when it is opened', async () => {
    engine.processImage.mockImplementation(never);
    await openImage();
    await tools();
    pressSave();
    await waitFor(() => expect(engine.processImage).toHaveBeenCalledTimes(1));
    const first = engine.processImage.mock.calls[0]![3] as AbortSignal;

    act(() => document.querySelector<HTMLDialogElement>('dialog[open]')!.close());
    expect(first.aborted).toBe(true);

    pressSave();
    await waitFor(() => expect(engine.processImage).toHaveBeenCalledTimes(2), settled);
    expect((engine.processImage.mock.calls[1]![3] as AbortSignal).aborted).toBe(false);
  });

  it('tries a failed estimate again when the sheet is opened again', async () => {
    engine.processImage.mockRejectedValueOnce(new ImageError('unreadable'));
    await openImage();
    await tools();
    pressSave();
    await waitFor(() =>
      expect(sheet().getByRole('status').textContent).toBe('Could not read this image.'),
    );

    act(() => document.querySelector<HTMLDialogElement>('dialog[open]')!.close());
    pressSave();
    await waitFor(() => expect(sheet().getByRole('status').textContent).toContain('6 B'), settled);
    expect(engine.processImage).toHaveBeenCalledTimes(2);
    expect((sheet().getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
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
    // The last result stays, dimmed, with its size, while the next one is made.
    expect(status().textContent).toMatch(/^14 B\s*to\s*600 B\s*400 × 300$/);
    expect(status().ariaBusy).toBe('true');
    expect(sheet().getByRole('img', { name: 'Working' })).toBeDefined();
    expect(sheet().getByText('Auto')).toBeDefined();
    await waitFor(() => expect(status().textContent).toContain('2 KB'), settled);
    // The two sizes say that it was made smaller; no sentence says it again.
    expect(status().textContent).toContain('400 × 300to200 × 150');
    expect(sheet().queryByText('Made smaller to fit.')).toBeNull();
    // The quality the engine settled on.
    expect(sheet().getByText('55')).toBeDefined();

    choose('Custom');
    fireEvent.change(sheet().getByRole('textbox', { name: 'Limit in kilobytes' }), {
      target: { value: '1' },
    });
    // What the last limit did is still shown, with its quality, until this one has an answer.
    expect(status().textContent).toContain('400 × 300to200 × 150');
    expect(sheet().getByText('55')).toBeDefined();
    await waitFor(() => expect(sheet().getByText('Cannot get under 1 KB.')).toBeDefined(), settled);
  });

  it('saves a new file beside the original and never touches the original', async () => {
    const { folder, item } = await openImage('photo.png');
    await tools();
    press('Flip horizontal');
    // Reached from inside the app, as from a folder.
    history.replaceState({ inApp: true }, '', '/');
    const entries = history.length;
    pressSave();
    await waitFor(() => expect(sheet().getByRole('status').textContent).toContain('6 B'));
    fireEvent.click(sheet().getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(location.pathname).toMatch(/^\/open\//));
    // The copy took the picture's place in history: Back goes where it went before.
    expect(history.length).toBe(entries);
    expect(history.state).toEqual({ inApp: true });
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
    // Saved, so nothing was left behind.
    cleanup();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(useToast.getState().current?.message).toBe('Saved');
  });

  it('saves what is chosen when Save is tapped, not the result before it', async () => {
    const pending: Record<string, (result: ReturnType<typeof made>) => void> = {};
    engine.processImage.mockImplementation(
      (_blob, _edits, output: { format: string }) =>
        new Promise((resolve) => (pending[output.format] = resolve)),
    );
    await openImage();
    await tools();
    pressSave();
    await waitFor(() => expect(pending.jpeg).toBeDefined());
    await act(async () => pending.jpeg!(made('as jpeg')));
    await waitFor(() => expect(sheet().getByRole('status').textContent).toContain('7 B'));

    // A new choice, and Save before the engine has even started on it.
    choose('WebP');
    const save = sheet().getByRole('button', { name: 'Save' });
    fireEvent.click(save);
    expect(save.getAttribute('aria-busy')).toBe('true');
    // The choice is held still until it is saved.
    expect((sheet().getByRole('radio', { name: 'PNG' }) as HTMLButtonElement).disabled).toBe(true);
    expect(store.createItem).toHaveBeenCalledTimes(2);

    await waitFor(() => expect(pending.webp).toBeDefined(), settled);
    await act(async () => pending.webp!(made('as webp')));
    await waitFor(() => expect(location.pathname).toMatch(/^\/open\//));
    const created = (await getItem(location.pathname.split('/')[2]!))!;
    expect([created.name, created.mime]).toEqual(['photo.webp', 'image/webp']);
    expect(await (await getBlob(created.id))!.text()).toBe('as webp');
  });

  it('makes the result again for edits made between two openings', async () => {
    engine.processImage.mockImplementation(async (_blob, edits) => made(JSON.stringify(edits)));
    await openImage();
    await tools();
    pressSave();
    await waitFor(() => expect(sheet().getByRole('status').textContent).toContain('2 B'));
    act(() => document.querySelector<HTMLDialogElement>('dialog[open]')!.close());

    press('Rotate');
    pressSave();
    // The result of the picture as it was is not shown for the picture as it is.
    expect(sheet().getByRole('status').textContent).not.toContain('2 B');
    fireEvent.click(sheet().getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(location.pathname).toMatch(/^\/open\//));
    const created = (await getItem(location.pathname.split('/')[2]!))!;
    expect(await (await getBlob(created.id))!.text()).toBe('{"rotate":90}');
    expect(created.name).toBe('photo (edited).jpg');
    expect(engine.processImage).toHaveBeenCalledTimes(2);
  });

  it('puts the copy at the top when the folder was trashed meanwhile', async () => {
    const { folder } = await openImage();
    await tools();
    pressSave();
    await waitFor(() => expect(sheet().getByRole('status').textContent).toContain('6 B'));
    await trashItems([folder.id]);
    fireEvent.click(sheet().getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(location.pathname).toMatch(/^\/open\//));
    const created = (await getItem(location.pathname.split('/')[2]!))!;
    expect(created).toMatchObject({ name: 'photo.jpg', parentId: null, trashedAt: null });
  });

  it('stays where the user went when they left while the copy was written', async () => {
    let write!: () => void;
    const { unmount } = await openImage();
    await tools();
    press('Rotate');
    pressSave();
    await waitFor(() => expect(sheet().getByRole('status').textContent).toContain('6 B'));
    store.createItem.mockImplementationOnce(async (input) => {
      await new Promise<void>((resolve) => (write = resolve));
      return (store.real as typeof createItem)(input);
    });
    fireEvent.click(sheet().getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(write).toBeDefined());

    unmount();
    write();
    await waitFor(() => expect(useToast.getState().current?.message).toBe('Saved'));
    expect(location.pathname).toBe('/');
  });

  it('waits for a running estimate instead of encoding twice', async () => {
    let finish!: (result: ReturnType<typeof made>) => void;
    engine.processImage.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await openImage();
    await tools();
    pressSave();
    await waitFor(() => expect(engine.processImage).toHaveBeenCalledTimes(1));
    // Sharing needs the tap itself: it waits for the result to be there, and says so.
    for (const name of ['Share', 'Export']) {
      expect(sheet().getByRole('button', { name }).getAttribute('aria-disabled')).toBe('true');
      fireEvent.click(sheet().getByRole('button', { name }));
    }
    expect(sheet().getByRole('button', { name: 'Share' }).getAttribute('aria-busy')).toBeNull();
    const save = sheet().getByRole('button', { name: 'Save' });
    fireEvent.click(save);
    fireEvent.click(save);
    expect(save.getAttribute('aria-busy')).toBe('true');

    await act(async () => finish(made('late')));
    await waitFor(() => expect(location.pathname).toMatch(/^\/open\//));
    expect(platform.shareFile).not.toHaveBeenCalled();
    expect(platform.saveFile).not.toHaveBeenCalled();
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
    // Only converted: its own name in the new format.
    expect([await (blob as Blob).text(), name]).toEqual(['result', 'photo.jpg']);
    await waitFor(() => expect(useToast.getState().current?.message).toBe('Saved'));
    expect(document.querySelector('dialog[open]')).toBeNull();

    press('Rotate');
    pressSave();
    await waitFor(() =>
      expect(
        sheet().getByRole('button', { name: 'Share' }).getAttribute('aria-disabled'),
      ).toBeNull(),
    );
    fireEvent.click(sheet().getByRole('button', { name: 'Share' }));
    await waitFor(() => expect(platform.shareFile).toHaveBeenCalledTimes(1));
    expect(platform.shareFile.mock.calls[0]![1]).toBe('photo (edited).jpg');
    // Nothing was added to the app.
    expect(location.pathname).toBe('/');
  });

  it.each(['Export', 'Share'])(
    'does not call edits discarded that left by %s, only ones made after',
    async (way) => {
      const first = await openImage();
      await tools();
      press('Rotate');
      pressSave();
      await waitFor(() => expect(sheet().getByRole('status').textContent).toContain('6 B'));
      fireEvent.click(sheet().getByRole('button', { name: way }));
      await waitFor(() => expect(document.querySelector('dialog[open]')).toBeNull());
      const sent = way === 'Export' ? 'Saved' : 'Shared';
      expect(useToast.getState().current?.message).toBe(sent);
      first.unmount();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(useToast.getState().current?.message).toBe(sent);

      // The same again, with a step after the file went out: that step is lost.
      const second = await openImage();
      await tools();
      press('Rotate');
      pressSave();
      await waitFor(() => expect(sheet().getByRole('status').textContent).toContain('6 B'));
      fireEvent.click(sheet().getByRole('button', { name: way }));
      await waitFor(() => expect(document.querySelector('dialog[open]')).toBeNull());
      press('Flip vertical');
      second.unmount();
      await waitFor(() => expect(useToast.getState().current?.message).toBe('Edits discarded'));
    },
  );

  it('keeps quiet about edits whose copy was written after the sheet was closed', async () => {
    let write!: () => void;
    const { unmount } = await openImage();
    await tools();
    press('Rotate');
    pressSave();
    await waitFor(() => expect(sheet().getByRole('status').textContent).toContain('6 B'));
    store.createItem.mockImplementationOnce(async (input) => {
      await new Promise<void>((resolve) => (write = resolve));
      return (store.real as typeof createItem)(input);
    });
    fireEvent.click(sheet().getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(write).toBeDefined());
    act(() => document.querySelector<HTMLDialogElement>('dialog[open]')!.close());

    write();
    await waitFor(() => expect(useToast.getState().current?.message).toBe('Saved'));
    // Still on the picture, which the closed sheet did not leave.
    expect(location.pathname).toBe('/');
    unmount();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(useToast.getState().current?.message).toBe('Saved');
  });

  it('is not held by a share that never answers', async () => {
    platform.shareFile.mockReturnValue(never());
    await openImage();
    await tools();
    pressSave();
    await waitFor(() => expect(sheet().getByRole('status').textContent).toContain('6 B'));
    fireEvent.click(sheet().getByRole('button', { name: 'Share' }));
    await waitFor(() => expect(platform.shareFile).toHaveBeenCalledTimes(1));

    const share = sheet().getByRole('button', { name: 'Share' });
    await waitFor(() => expect(share.getAttribute('aria-busy')).toBeNull());
    expect((sheet().getByRole('radio', { name: 'PNG' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(sheet().getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(location.pathname).toMatch(/^\/open\//));
  });

  it('says so when sharing fails, though nothing waited for it', async () => {
    platform.shareFile.mockRejectedValue(new Error('no'));
    await openImage();
    await tools();
    pressSave();
    await waitFor(() => expect(sheet().getByRole('status').textContent).toContain('6 B'));
    fireEvent.click(sheet().getByRole('button', { name: 'Share' }));
    expect((await sheet().findByRole('alert')).textContent).toBe(
      'Could not share. Use Export instead.',
    );
  });

  it('shares a result it is showing again at once, without making it again', async () => {
    await openImage();
    await tools();
    pressSave();
    await waitFor(() => expect(sheet().getByRole('status').textContent).toContain('6 B'));
    choose('WebP');
    choose('JPEG');
    const share = sheet().getByRole('button', { name: 'Share' });
    expect(share.getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(share);
    // Within the tap: no timer, no encode.
    await act(async () => {});
    expect(platform.shareFile).toHaveBeenCalledTimes(1);
    expect(engine.processImage).toHaveBeenCalledTimes(1);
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
