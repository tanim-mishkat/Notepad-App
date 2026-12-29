// Mark up and Fill, as the screen offers them: what is saved, what is withheld meanwhile.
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
import { PdfError, type FormField } from './engine';
import type { LayerProps } from './PageView';
import PdfScreen from './PdfScreen';
import { loadSignature } from './signature';
import type { ViewerHandle } from './Viewer';

const engine = vi.hoisted(() => ({
  open: vi.fn(),
  applyMarks: vi.fn(),
  readForm: vi.fn(),
  fillForm: vi.fn(),
}));
vi.mock('./engine', async (original) => ({ ...(await original<typeof Engine>()), ...engine }));
const platform = vi.hoisted(() => ({ saveFile: vi.fn(), shareFile: vi.fn(), pickFiles: vi.fn() }));
vi.mock('../../platform', () => platform);
vi.mock('./picture', () => ({ pictureSize: vi.fn(async () => ({ width: 400, height: 200 })) }));
// How much of the screen the keyboard covers.
const keyboard = vi.hoisted(() => ({ inset: 0 }));
vi.mock('../note/useKeyboardInset', () => ({ useKeyboardInset: () => keyboard.inset }));

// The first page, a pixel to a point, with whatever is laid over it; the middle of it is seen.
const viewer = vi.hoisted(() => ({ goTo: vi.fn() }));
vi.mock('./Viewer', () => ({
  default: function Viewer({
    ref,
    layer: Layer,
  }: {
    ref: Ref<ViewerHandle>;
    layer?: ComponentType<LayerProps>;
  }) {
    useImperativeHandle(ref, () => ({
      goTo: viewer.goTo,
      zoomBy: () => {},
      resetZoom: () => {},
      page: () => 0,
      centre: () => ({ page: 0, x: 306, y: 396 }),
    }));
    return (
      <div data-testid="viewer">
        {Layer && <Layer page={0} size={{ width: 612, height: 792 }} view={1} />}
      </div>
    );
  },
}));

const PAGE = { width: 612, height: 792, rotation: 0 as const };
const fakeDoc = (count: number, more: Partial<Engine.PdfInfo> = {}) => ({
  info: {
    pages: Array.from({ length: count }, () => PAGE),
    encrypted: false,
    hasForm: false,
    bytes: 10,
    ...more,
  },
  render: vi.fn(async () => {}),
  text: vi.fn(async () => []),
  links: vi.fn(async () => []),
  destroy: vi.fn(),
});

const spot = (y: number) => ({ page: 0, rect: { x: 20, y, width: 160, height: 20 } });
const field = (name: string, y: number, more: Partial<FormField> = {}): FormField => ({
  name,
  kind: 'text',
  value: '',
  readOnly: false,
  ...spot(y),
  widgets: [spot(y)],
  ...more,
});
const FORM = [
  field('name', 100, { label: 'Full name', value: 'Ada' }),
  field('ref', 130, { value: 'R-1', readOnly: true }),
  field('agree', 160, { kind: 'checkbox', value: false, label: 'I agree' }),
  field('city', 190),
];

beforeAll(() => {
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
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
  keyboard.inset = 0;
  engine.applyMarks.mockResolvedValue(new Blob(['marked']));
  engine.fillForm.mockResolvedValue(new Blob(['filled']));
  engine.readForm.mockResolvedValue(FORM);
  useToast.setState({ current: null });
  history.replaceState(null, '', '/');
  await Promise.all(db.tables.map((table) => table.clear()));
});

afterEach(cleanup);

function Screen({ item }: { item: Item }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <TopBarSlot value={slot}>
      <div ref={setSlot} />
      <PdfScreen item={item} />
    </TopBarSlot>
  );
}

async function show(doc: ReturnType<typeof fakeDoc>) {
  engine.open.mockResolvedValue(doc);
  const folder = await createItem({ kind: 'folder', name: 'Work' });
  const item = await createItem({
    kind: 'pdf',
    name: 'Report.pdf',
    parentId: folder.id,
    blob: new Blob(['the original']),
  });
  const view = render(<Screen item={item} />);
  render(<ItemSheet />);
  await screen.findByTestId('viewer');
  return { folder, item, view };
}

const tools = (name = 'PDF tools') =>
  within(screen.getByRole('toolbar', { name }))
    .getAllByRole('button')
    .map((button) => button.getAttribute('aria-label'));
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const press = (name: string) => fireEvent.click(button(name));
const off = (name: string) => button(name).getAttribute('aria-disabled') === 'true';
const names = async (folder: Item) => (await listChildren(folder.id)).map(({ name }) => name);
const said = () => useToast.getState().current;
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 60)));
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
const VIEW_TOOLS = ['Find', 'Pages', 'Mark up', 'Compress', 'Resize pages', 'Save as images'];
const MARK_TOOLS = ['Mark up', 'Text', 'Draw', 'Highlight', 'Shape', 'Image', 'Sign'];

const layer = () => document.querySelector<HTMLElement>('.pdf-marks')!;
const marksShown = () =>
  [...document.querySelectorAll('[data-mark]')].map((mark) => mark.getAttribute('aria-label'));
type Where = [number, number];
const at = ([clientX, clientY]: Where, more = {}) => ({
  clientX,
  clientY,
  pointerId: 1,
  button: 0,
  pointerType: 'mouse',
  ...more,
});
function drag(on: Element, [first, ...rest]: Where[]) {
  fireEvent.pointerDown(on, at(first!));
  for (const where of rest) fireEvent.pointerMove(on, at(where));
  fireEvent.pointerUp(on, at(rest.at(-1) ?? first!));
}
function tap(on: Element, where: Where) {
  const finger = { pointerType: 'touch' };
  fireEvent.pointerDown(on, at(where, finger));
  fireEvent.pointerUp(on, at(where, finger));
  fireEvent.click(on, at(where, finger));
}
const LINE: Where[] = [
  [100, 100],
  [200, 180],
];
const INK = {
  type: 'ink',
  page: 0,
  points: [
    [
      [100, 100],
      [200, 180],
    ],
  ],
  width: 2,
  color: '#111111',
};
/** One line drawn on the page, with the pen still in hand. */
async function drawn(doc = fakeDoc(3)) {
  const shown = await show(doc);
  press('Mark up');
  press('Draw');
  drag(layer(), LINE);
  return shown;
}
const marksSaved = () => engine.applyMarks.mock.calls[0]!;

describe('marking up', () => {
  it('has its tools in place of the viewer’s, and nothing to save yet', async () => {
    await show(fakeDoc(3));
    expect(tools()).toEqual(VIEW_TOOLS);
    press('Mark up');
    expect(screen.queryByRole('toolbar', { name: 'PDF tools' })).toBeNull();
    expect(tools('Mark-up tools')).toEqual(MARK_TOOLS);
    expect(screen.getByText('No marks yet')).toBeTruthy();
    expect(button('Save').disabled).toBe(true);
    expect([off('Undo'), off('Redo')]).toEqual([true, true]);
    // The form is not asked for where there is none.
    expect(engine.readForm).not.toHaveBeenCalled();
  });

  it('saves the marks as a new file beside the original, which stays as it was', async () => {
    const { folder, item } = await drawn();
    expect(marksShown()).toEqual(['Drawing']);
    expect(button('Save').disabled).toBe(false);

    press('Save');
    await waitFor(async () => expect(await names(folder)).toHaveLength(2));
    expect(await names(folder)).toEqual(['Report (marked).pdf', 'Report.pdf']);
    const [file, marks, options] = marksSaved();
    expect(await (file as Blob).text()).toBe('the original');
    expect(marks).toEqual([INK]);
    // No form: nothing to make part of the page.
    expect(options).toEqual({ flatten: false });
    expect(engine.applyMarks).toHaveBeenCalledTimes(1);

    const created = (await listChildren(folder.id))[0]!;
    expect(await (await getBlob(created.id))!.text()).toBe('marked');
    expect(await (await getBlob(item.id))!.text()).toBe('the original');
    await waitFor(() => expect(location.pathname).toBe(`/open/${created.id}`));
    expect(said()!.message).toBe('Saved');
  });

  it('saves text that is still being typed, and no text that was never typed', async () => {
    await show(fakeDoc(1));
    press('Mark up');
    press('Text');
    tap(layer(), [120, 300]);
    const typing = screen.getByRole('textbox', { name: 'Text' });
    expect(document.activeElement).toBe(typing);
    // Nothing typed is nothing to save.
    expect(button('Save').disabled).toBe(true);

    fireEvent.change(typing, { target: { value: 'Approved' } });
    press('Save');
    await waitFor(() => expect(engine.applyMarks).toHaveBeenCalled());
    expect(marksSaved()[1]).toEqual([
      expect.objectContaining({ type: 'text', page: 0, x: 120, text: 'Approved', size: 14 }),
    ]);
  });

  it('changes the selected mark from the bar: its colour, its width, and takes it away', async () => {
    await drawn();
    // The pen is put down, and the line picked up.
    press('Draw');
    tap(button('Drawing'), [150, 140]);
    const colours = within(screen.getByRole('group', { name: 'Colour' }));
    expect(colours.getAllByRole('button').map((one) => one.getAttribute('aria-label'))).toEqual([
      'Black',
      'Red',
      'Blue',
      'Green',
    ]);
    fireEvent.click(colours.getByRole('button', { name: 'Blue' }));
    expect(colours.getByRole('button', { name: 'Blue' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('group', { name: 'Width, 2 points' })).toBeTruthy();
    press('Thicker');
    expect(screen.getByRole('group', { name: 'Width, 4 points' })).toBeTruthy();

    press('Save');
    await waitFor(() => expect(engine.applyMarks).toHaveBeenCalled());
    expect(marksSaved()[1]).toEqual([{ ...INK, color: '#1a56db', width: 4 }]);
  });

  it('deletes the selected mark, and then has nothing to save', async () => {
    await drawn();
    press('Draw');
    tap(button('Drawing'), [150, 140]);
    press('Delete');
    expect(marksShown()).toEqual([]);
    expect(button('Save').disabled).toBe(true);
    expect(screen.getByText('No marks yet')).toBeTruthy();
  });

  it('takes back and puts back every step, from the bar and from the keyboard', async () => {
    await drawn();
    drag(layer(), [
      [300, 300],
      [400, 300],
    ]);
    expect(marksShown()).toHaveLength(2);
    expect([off('Undo'), off('Redo')]).toEqual([false, true]);

    press('Undo');
    expect(marksShown()).toHaveLength(1);
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(marksShown()).toHaveLength(0);
    expect([off('Undo'), off('Redo'), button('Save').disabled]).toEqual([true, false, true]);

    press('Redo');
    expect(marksShown()).toHaveLength(1);
    fireEvent.keyDown(window, { key: 'y', ctrlKey: true });
    expect(marksShown()).toHaveLength(2);
    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    fireEvent.keyDown(window, { key: 'Z', metaKey: true, shiftKey: true });
    expect(marksShown()).toHaveLength(2);
    expect(off('Redo')).toBe(true);
  });

  it('puts a picture, picked through the platform, in the middle of what is seen', async () => {
    const picture = new Blob(['png'], { type: 'image/png' });
    platform.pickFiles.mockResolvedValue([picture]);
    await show(fakeDoc(1));
    press('Mark up');
    press('Image');
    await waitFor(() => expect(marksShown()).toEqual(['Picture']));
    expect(platform.pickFiles).toHaveBeenCalledWith({ accept: 'image/*' });
    // Selected, to be moved to where it belongs.
    expect(button('Picture').getAttribute('aria-pressed')).toBe('true');

    press('Save');
    await waitFor(() => expect(engine.applyMarks).toHaveBeenCalled());
    // Two fifths of the page at most, in its own shape, around the middle.
    expect(marksSaved()[1]).toEqual([
      { type: 'image', page: 0, x: 183.6, y: 334.8, width: 244.8, height: 122.4, image: picture },
    ]);
  });

  it('adds nothing when no picture is picked', async () => {
    platform.pickFiles.mockResolvedValue([]);
    await show(fakeDoc(1));
    press('Mark up');
    press('Image');
    await settle();
    expect(marksShown()).toEqual([]);
  });

  it('stamps the signature drawn in its sheet, and keeps it on the device', async () => {
    await show(fakeDoc(1));
    press('Mark up');
    press('Sign');
    await screen.findByText('Sign here');
    const pad = document.querySelector<HTMLElement>('.pdf-sign')!;
    drag(pad, [
      [10, 40],
      [110, 10],
      [210, 60],
    ]);
    press('Place');
    await waitFor(() => expect(marksShown()).toEqual(['Drawing']));
    expect(button('Drawing').getAttribute('aria-pressed')).toBe('true');
    expect(await loadSignature()).toMatchObject({ width: 200, height: 50 });

    press('Save');
    await waitFor(() => expect(engine.applyMarks).toHaveBeenCalled());
    const [stamp] = marksSaved()[1] as Extract<Engine.Mark, { type: 'ink' }>[];
    // In black, a third of the page wide at most, around the middle of what is seen.
    expect(stamp).toMatchObject({ type: 'ink', page: 0, color: '#111111' });
    const xs = stamp!.points.flat().map(([x]) => x);
    const ys = stamp!.points.flat().map(([, y]) => y);
    expect([Math.min(...xs), Math.max(...xs)]).toEqual([198.9, 413.1]);
    expect((Math.min(...ys) + Math.max(...ys)) / 2).toBeCloseTo(396, 0);
  });

  it('closes what is nearest first: the typing, the selection, the tool, then the mode', async () => {
    await show(fakeDoc(1));
    press('Mark up');
    press('Text');
    tap(layer(), [120, 300]);
    fireEvent.change(screen.getByRole('textbox', { name: 'Text' }), { target: { value: 'Hi' } });

    act(() => void dismissTop());
    expect(screen.queryByRole('textbox', { name: 'Text' })).toBeNull();
    expect(button('Text: Hi').getAttribute('aria-pressed')).toBe('true');
    act(() => void dismissTop());
    expect(button('Text: Hi').getAttribute('aria-pressed')).toBe('false');

    press('Draw');
    expect(button('Draw').getAttribute('aria-pressed')).toBe('true');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(button('Draw').getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('toolbar', { name: 'Mark-up tools' })).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('toolbar', { name: 'Mark-up tools' })).toBeNull();
    // The mark is still there, and still to be saved.
    expect(marksShown()).toEqual(['Text: Hi']);
    expect(screen.getByText('Unsaved marks')).toBeTruthy();
  });

  it('writes once however Save is pressed, and holds the marks still meanwhile', async () => {
    let done!: (file: Blob) => void;
    engine.applyMarks.mockReturnValue(new Promise<Blob>((resolve) => (done = resolve)));
    const { folder } = await drawn();
    press('Save');
    press('Save');
    drag(layer(), [
      [300, 300],
      [400, 300],
    ]);
    press('Undo');
    expect(marksShown()).toHaveLength(1);
    await act(async () => done(new Blob(['marked'])));
    await waitFor(async () => expect(await names(folder)).toHaveLength(2));
    expect(engine.applyMarks).toHaveBeenCalledTimes(1);
  });

  it('keeps the marks, and Save, after a failure that may pass', async () => {
    engine.applyMarks.mockRejectedValue(new Error('disk'));
    const { folder } = await drawn();
    press('Save');
    await screen.findByText('Could not save. Try again.');
    expect(await names(folder)).toEqual(['Report.pdf']);
    expect(marksShown()).toHaveLength(1);
    expect(button('Save').disabled).toBe(false);
    expect(tools('Mark-up tools')).toEqual(MARK_TOOLS);
  });

  it.each([
    ['protected', 'Protected'],
    ['damaged', 'Damaged'],
  ] as const)(
    'lets the marks go and turns to view only once a save says the file is %s',
    async (code, word) => {
      engine.applyMarks.mockRejectedValue(new PdfError(code));
      const { folder, item, view } = await drawn();
      press('Save');
      await waitFor(() => expect(said()?.message).toBe(`${word}. Changes discarded.`));
      expect(said()!.action).toBeFalsy();
      expect(await names(folder)).toEqual(['Report.pdf']);

      expect(screen.queryByRole('toolbar', { name: 'Mark-up tools' })).toBeNull();
      expect(tools()).toEqual(['Find']);
      expect(screen.getByText(`${word}. View only.`)).toBeTruthy();
      expect(marksShown()).toEqual([]);
      expect(screen.queryByText('Unsaved marks')).toBeNull();
      expect(menu(item).rows).toEqual(expect.arrayContaining(HANDS_ON));

      view.unmount();
      await settle();
      expect(said()!.message).toBe(`${word}. Changes discarded.`);
    },
  );

  it.each(['protected', 'too-large'] as const)(
    'is not offered for a file that is %s',
    async (why) => {
      await show(fakeDoc(2, { readOnly: why, hasForm: true }));
      expect(tools()).toEqual(['Find']);
      // Nor is its form asked for.
      expect(engine.readForm).not.toHaveBeenCalled();
    },
  );
});

describe('unsaved marks', () => {
  it('leave the viewer only Find and the way back to them, with the marks still shown', async () => {
    await drawn();
    press('Mark up');
    expect(tools()).toEqual(['Find']);
    expect(screen.getByText('Unsaved marks')).toBeTruthy();
    // Not Pages: one place holds unsaved changes at a time.
    for (const name of ['Pages', 'Fill', 'Compress', 'Resize pages', 'Save as images']) {
      expect([name, screen.queryByRole('button', { name })]).toEqual([name, null]);
    }
    expect(marksShown()).toEqual(['Drawing']);

    press('Mark up');
    expect(tools('Mark-up tools')).toEqual(MARK_TOOLS);
    expect(button('Save').disabled).toBe(false);
  });

  it('keep the file’s own menu from handing on the file as it was, in either mode', async () => {
    const { item } = await show(fakeDoc(3));
    press('Mark up');
    expect(menu(item).rows).toEqual(expect.arrayContaining(HANDS_ON));
    press('Draw');
    drag(layer(), LINE);
    for (const mode of ['markup', 'view']) {
      const { rows, text } = menu(item);
      expect([mode, rows]).toEqual([mode, ['Rename', 'Move', 'Pin', 'Delete']]);
      expect(text).toContain('Save your marks to share or export.');
      press('Mark up');
    }
  });

  it('give everything back once Undo leaves none', async () => {
    const { item } = await drawn();
    press('Undo');
    expect(menu(item).rows).toEqual(expect.arrayContaining(HANDS_ON));
    press('Mark up');
    expect(tools()).toEqual(VIEW_TOOLS);
    expect(screen.queryByText('Unsaved marks')).toBeNull();
  });

  it('are said to be discarded on leaving, and Undo brings them back where they were made', async () => {
    const { item, view } = await drawn();
    view.unmount();
    await waitFor(() => expect(said()?.message).toBe('Edits discarded'));
    expect(said()!.action!.label).toBe('Undo');

    act(() => said()!.action!.run());
    expect(location.pathname).toBe(`/open/${item.id}`);
    render(<Screen item={item} />);
    await waitFor(() => expect(marksShown()).toEqual(['Drawing']));
    expect(tools('Mark-up tools')).toEqual(MARK_TOOLS);
    press('Save');
    await waitFor(() => expect(engine.applyMarks).toHaveBeenCalled());
    expect(marksSaved()[1]).toEqual([INK]);
  });

  it('say nothing on leaving once they are saved, or when there are none', async () => {
    const { view } = await drawn();
    press('Save');
    await waitFor(() => expect(said()?.message).toBe('Saved'));
    view.unmount();
    await settle();
    expect(said()!.message).toBe('Saved');
    cleanup();

    useToast.setState({ current: null });
    const again = await show(fakeDoc(1));
    press('Mark up');
    again.view.unmount();
    await settle();
    expect(said()).toBeNull();
  });
});

describe('a file with a form', () => {
  const form = (more: Partial<Engine.PdfInfo> = {}) => fakeDoc(2, { hasForm: true, ...more });

  it('offers Fill once the form is read, of the file itself', async () => {
    let read!: (fields: FormField[]) => void;
    engine.readForm.mockReturnValue(new Promise<FormField[]>((resolve) => (read = resolve)));
    await show(form());
    expect(tools()).toEqual(['Find', 'Pages', 'Mark up', 'Fill', ...VIEW_TOOLS.slice(3)]);
    expect(off('Fill')).toBe(true);
    press('Fill');
    expect(screen.queryByRole('toolbar', { name: 'Form tools' })).toBeNull();

    await act(async () => read(FORM));
    expect(off('Fill')).toBe(false);
    expect(await (engine.readForm.mock.calls[0]![0] as Blob).text()).toBe('the original');
    press('Fill');
    expect(tools('Form tools')).toEqual(['Fill', 'Previous field', 'Next field']);
    expect(screen.getByText('3 fields')).toBeTruthy();
    expect(button('Save').disabled).toBe(true);
  });

  it('saves the answers as a new file beside the original, which stays as it was', async () => {
    const { folder, item } = await show(form());
    await waitFor(() => expect(off('Fill')).toBe(false));
    press('Fill');
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Grace' } });
    fireEvent.click(screen.getByLabelText('I agree'));
    expect(button('Save').disabled).toBe(false);

    press('Save');
    await waitFor(async () => expect(await names(folder)).toHaveLength(2));
    expect(await names(folder)).toEqual(['Report (filled).pdf', 'Report.pdf']);
    // Only what was answered, and nothing that would make the form part of the page.
    expect(engine.fillForm).toHaveBeenCalledTimes(1);
    const call = engine.fillForm.mock.calls[0]!;
    expect(await (call[0] as Blob).text()).toBe('the original');
    expect(call.slice(1)).toEqual([{ name: 'Grace', agree: true }]);
    expect(engine.applyMarks).not.toHaveBeenCalled();
    expect(await (await getBlob(item.id))!.text()).toBe('the original');
    const created = (await listChildren(folder.id))[0]!;
    await waitFor(() => expect(location.pathname).toBe(`/open/${created.id}`));
  });

  it('steps through the fields that can be answered, and says where it is', async () => {
    await show(form());
    await waitFor(() => expect(off('Fill')).toBe(false));
    press('Fill');
    press('Next field');
    expect(document.activeElement).toBe(screen.getByLabelText('Full name'));
    expect(screen.getByText('1 of 3')).toBeTruthy();
    expect([off('Previous field'), off('Next field')]).toEqual([true, false]);
    // Past the one the file locks.
    press('Next field');
    expect(document.activeElement).toBe(screen.getByLabelText('I agree'));
    press('Next field');
    expect(document.activeElement).toBe(screen.getByLabelText('city'));
    expect(screen.getByText('3 of 3')).toBeTruthy();
    expect([off('Previous field'), off('Next field')]).toEqual([false, true]);
    press('Previous field');
    expect(document.activeElement).toBe(screen.getByLabelText('I agree'));
  });

  it('leaves a field with Escape before it leaves the form', async () => {
    await show(form());
    await waitFor(() => expect(off('Fill')).toBe(false));
    press('Fill');
    const name = screen.getByLabelText('Full name');
    act(() => name.focus());
    fireEvent.keyDown(name, { key: 'Escape' });
    expect(document.activeElement).not.toBe(name);
    expect(screen.getByRole('toolbar', { name: 'Form tools' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('toolbar', { name: 'Form tools' })).toBeNull();
  });

  it('withholds the file while answers are unsaved, and shows them while it is read', async () => {
    const { item } = await show(form());
    await waitFor(() => expect(off('Fill')).toBe(false));
    press('Fill');
    fireEvent.change(screen.getByLabelText('city'), { target: { value: 'Dhaka' } });
    for (const mode of ['fill', 'view']) {
      const { rows, text } = menu(item);
      expect([mode, rows]).toEqual([mode, ['Rename', 'Move', 'Pin', 'Delete']]);
      expect(text).toContain('Save your answers to share or export.');
      if (mode === 'fill') press('Fill');
    }
    expect(tools()).toEqual(['Find']);
    expect(screen.getByText('Unsaved answers')).toBeTruthy();
    for (const name of ['Pages', 'Mark up'])
      expect(screen.queryByRole('button', { name })).toBeNull();
    // Shown, and not to be changed from here.
    const city = screen.getByLabelText<HTMLInputElement>('city');
    expect([city.value, city.disabled]).toEqual(['Dhaka', true]);

    press('Fill');
    fireEvent.change(screen.getByLabelText('city'), { target: { value: '' } });
    expect(menu(item).rows).toEqual(expect.arrayContaining(HANDS_ON));
    press('Fill');
    expect(tools()).toContain('Mark up');
  });

  it('says that unsaved answers were discarded on leaving, and Undo brings them back', async () => {
    const { item, view } = await show(form());
    await waitFor(() => expect(off('Fill')).toBe(false));
    press('Fill');
    fireEvent.change(screen.getByLabelText('city'), { target: { value: 'Dhaka' } });
    view.unmount();
    await waitFor(() => expect(said()?.message).toBe('Edits discarded'));

    act(() => said()!.action!.run());
    render(<Screen item={item} />);
    await screen.findByRole('toolbar', { name: 'Form tools' });
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLInputElement>('city').value).toBe('Dhaka'),
    );
    press('Save');
    await waitFor(() => expect(engine.fillForm).toHaveBeenCalled());
    expect(engine.fillForm.mock.calls[0]![1]).toEqual({ city: 'Dhaka' });
  });

  it('lets the answers go and turns to view only once a save says the file is damaged', async () => {
    engine.fillForm.mockRejectedValue(new PdfError('damaged'));
    const { folder } = await show(form());
    await waitFor(() => expect(off('Fill')).toBe(false));
    press('Fill');
    fireEvent.click(screen.getByLabelText('I agree'));
    press('Save');
    await waitFor(() => expect(said()?.message).toBe('Damaged. Changes discarded.'));
    expect(await names(folder)).toEqual(['Report.pdf']);
    expect(tools()).toEqual(['Find']);
    expect(screen.getByText('Damaged. View only.')).toBeTruthy();
    expect(screen.queryByText('Unsaved answers')).toBeNull();
    expect(document.querySelector('[data-field]')).toBeNull();
  });

  it('is view only at once when its form cannot be read for damage', async () => {
    engine.readForm.mockRejectedValue(new PdfError('damaged'));
    await show(form());
    await waitFor(() => expect(tools()).toEqual(['Find']));
    expect(screen.getByText('Damaged. View only.')).toBeTruthy();
    // Nothing was being done: nothing is said to be lost.
    expect(said()).toBeNull();
  });

  it('has no Fill, and says why, for a kind of form that is not supported', async () => {
    engine.readForm.mockRejectedValue(new PdfError('xfa'));
    await show(form());
    await screen.findByText('This kind of PDF form is not supported.');
    expect(tools()).toEqual(VIEW_TOOLS);

    // The rest still works, and the reason stays with the reading.
    press('Mark up');
    expect(screen.queryByText('This kind of PDF form is not supported.')).toBeNull();
    expect(screen.queryByText('The saved copy’s form can’t be filled in.')).toBeNull();
  });

  it('has no Fill for a form with nothing to answer', async () => {
    engine.readForm.mockResolvedValue([FORM[1]!, field('secret', 10, { hidden: true })]);
    await show(form());
    await waitFor(() => expect(tools()).toEqual(VIEW_TOOLS));
    expect(screen.queryByText('This kind of PDF form is not supported.')).toBeNull();
  });

  it('says before Save that marks end the filling in, and makes the form part of the page', async () => {
    const { folder } = await show(form());
    expect(screen.queryByText("The saved copy's form can't be filled in.")).toBeNull();
    press('Mark up');
    expect(screen.getByText("The saved copy's form can't be filled in.")).toBeTruthy();
    press('Draw');
    drag(layer(), LINE);
    press('Save');
    await waitFor(async () => expect(await names(folder)).toHaveLength(2));
    expect(marksSaved().slice(1)).toEqual([[INK], { flatten: true }]);
    expect(engine.fillForm).not.toHaveBeenCalled();
  });

  it('keeps marking and filling apart: answers first, then no marks until they are saved', async () => {
    await show(form());
    await waitFor(() => expect(off('Fill')).toBe(false));
    press('Mark up');
    press('Draw');
    drag(layer(), LINE);
    press('Mark up');
    // With marks waiting, the form is shown as the file has it and is not offered.
    expect(tools()).toEqual(['Find']);
    expect(screen.queryByRole('button', { name: 'Fill' })).toBeNull();
    expect(document.querySelector('[data-field]')).toBeNull();
  });
});

describe('with the keyboard up', () => {
  /** How far the screen is held up from the bottom. */
  const lifted = () =>
    document.querySelector<HTMLElement>('[style*="padding-bottom"]')?.style.paddingBottom;

  it('keeps the bar over it, and brings the field being typed in into what is left', async () => {
    const { item, view } = await show(fakeDoc(2, { hasForm: true }));
    await waitFor(() => expect(off('Fill')).toBe(false));
    press('Fill');
    const city = screen.getByLabelText('city');
    act(() => city.focus());
    const seen = vi.spyOn(city, 'scrollIntoView');
    expect(lifted()).toBeUndefined();

    keyboard.inset = 280;
    view.rerender(<Screen item={item} />);
    expect(lifted()).toBe('280px');
    await waitFor(() => expect(seen).toHaveBeenCalledWith({ block: 'center', inline: 'nearest' }));

    // Reading again, the pages have the whole screen.
    press('Fill');
    expect(lifted()).toBeUndefined();
  });

  it('does the same for text being typed on a page', async () => {
    const { item, view } = await show(fakeDoc(1));
    press('Mark up');
    press('Text');
    tap(layer(), [120, 300]);
    const typing = screen.getByRole('textbox', { name: 'Text' });
    const seen = vi.spyOn(typing, 'scrollIntoView');
    keyboard.inset = 300;
    view.rerender(<Screen item={item} />);
    expect(lifted()).toBe('300px');
    await waitFor(() => expect(seen).toHaveBeenCalled());
  });
});

describe('on a phone', () => {
  it('keeps the tools that make another file behind More', async () => {
    const width = vi.spyOn(window, 'matchMedia').mockReturnValue({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    } as unknown as MediaQueryList);
    try {
      await show(fakeDoc(2, { hasForm: true }));
      await waitFor(() => expect(off('Fill')).toBe(false));
      expect(tools()).toEqual(['Find', 'Pages', 'Mark up', 'Fill', 'More']);
      press('More');
      const sheet = document.querySelector<HTMLElement>('dialog[aria-label="More tools"]')!;
      expect(
        within(sheet)
          .getAllByRole('button', { hidden: true })
          .map((row) => row.textContent),
      ).toEqual(['Compress', 'Resize pages', 'Save as images']);

      // Marking: the options and Save in a row of their own, over the tools.
      fireEvent.keyDown(window, { key: 'Escape' });
      press('Mark up');
      const [bar, save] = [screen.getByRole('toolbar', { name: 'Mark-up tools' }), button('Save')];
      expect(save.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    } finally {
      width.mockRestore();
    }
  });
});
