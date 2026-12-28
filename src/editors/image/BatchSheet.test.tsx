import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { Blob as NodeBlob } from 'node:buffer';
import { useState } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createItem, db, listChildren, type Item } from '../../db';
import { useToast } from '../../ui/toast';
import BatchSheet from './BatchSheet';
import type * as Engine from './engine';
import { ImageError } from './engine';

const engine = vi.hoisted(() => ({
  probe: vi.fn(),
  processImage: vi.fn(),
  supportedOutputs: vi.fn(),
}));
vi.mock('./engine', async (original) => ({ ...(await original<typeof Engine>()), ...engine }));

const made = () => ({ blob: new Blob(['smaller']), width: 4, height: 3, scaled: false });
const done = vi.fn();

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
  engine.supportedOutputs.mockResolvedValue(['jpeg', 'png', 'webp']);
  engine.probe.mockResolvedValue({ width: 4000, height: 3000, format: 'jpeg', animated: false });
  engine.processImage.mockImplementation(async () => made());
  useToast.setState({ current: null });
  await Promise.all(db.tables.map((table) => table.clear()));
});

afterEach(cleanup);

function Host({ items }: { items: Item[] }) {
  const [open, setOpen] = useState(true);
  return <BatchSheet open={open} items={items} onClose={() => setOpen(false)} onDone={done} />;
}

async function openBatch(names = ['a.jpg', 'b.png', 'c.heic']) {
  const images = [];
  for (const name of names) {
    images.push(await createItem({ kind: 'image', name, blob: new Blob([name]) }));
  }
  const note = await createItem({ kind: 'note', name: 'Plan', content: 'x' });
  render(<Host items={[images[0]!, note, ...images.slice(1)]} />);
  // The formats of this device are in.
  await within(document.querySelector('dialog')!).findByRole('radio', {
    name: 'WebP',
    hidden: true,
  });
  return images;
}

const sheet = () => within(document.querySelector<HTMLElement>('dialog')!);
const press = (name: string) =>
  fireEvent.click(sheet().getByRole('button', { name, hidden: true }));
const choose = (name: string) =>
  fireEvent.click(sheet().getByRole('radio', { name, hidden: true }));
const heading = () => sheet().getByRole('heading', { level: 2, hidden: true }).textContent;
const names = async () => (await listChildren(null)).map(({ name }) => name);
const open = () => document.querySelector('dialog')!.open;

describe('BatchSheet', () => {
  it('says how many images it will convert, leaving out what is not one', async () => {
    await openBatch();
    expect(heading()).toBe('3 images');
    expect(sheet().queryByRole('radio', { name: 'AVIF', hidden: true })).toBeNull();
    expect(sheet().getByRole('radio', { name: 'JPEG', hidden: true }).ariaChecked).toBe('true');
  });

  it('applies one format, limit and longest side to every image', async () => {
    await openBatch();
    choose('WebP');
    choose('500 KB');
    choose('1920');
    press('Convert');

    await waitFor(() => expect(useToast.getState().current?.message).toBe('3 saved'));
    expect(engine.processImage.mock.calls.map(([, edits, output]) => [edits, output])).toEqual(
      Array(3).fill([
        { resize: { width: 1920, height: 1440 } },
        { format: 'webp', maxBytes: 500_000 },
      ]),
    );
    expect(await names()).toEqual([
      'a (edited).webp',
      'a.jpg',
      'b (edited).webp',
      'b.png',
      'c (edited).webp',
      'c.heic',
      'Plan',
    ]);
    expect(done).toHaveBeenCalledTimes(1);
    expect(open()).toBe(false);
  });

  it('waits for a custom side to be a size', async () => {
    await openBatch();
    fireEvent.click(
      within(sheet().getByRole('radiogroup', { name: 'Longest side', hidden: true })).getByRole(
        'radio',
        { name: 'Custom', hidden: true },
      ),
    );
    const convert = sheet().getByRole('button', { name: 'Convert', hidden: true });
    expect((convert as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(
      sheet().getByRole('textbox', { name: 'Longest side in pixels', hidden: true }),
      {
        target: { value: '1000' },
      },
    );
    expect((convert as HTMLButtonElement).disabled).toBe(false);
    press('Convert');
    await waitFor(() => expect(useToast.getState().current?.message).toBe('3 saved'));
    expect(engine.processImage.mock.calls[0]![1]).toEqual({ resize: { width: 1000, height: 750 } });
  });

  it('shows which image it is on, and stops after it on Cancel', async () => {
    let finish!: (result: ReturnType<typeof made>) => void;
    engine.processImage.mockResolvedValueOnce(made()).mockImplementationOnce(
      (_blob, _edits, _output, signal: AbortSignal) =>
        new Promise((resolve, reject) => {
          finish = resolve;
          signal.addEventListener('abort', () =>
            reject(new DOMException('The operation was aborted.', 'AbortError')),
          );
        }),
    );
    await openBatch();
    press('Convert');

    await waitFor(() => expect(heading()).toBe('2 of 3'));
    const bar = sheet().getByRole('progressbar', { hidden: true });
    expect([bar.ariaValueNow, bar.ariaValueMax]).toEqual(['1', '3']);
    expect(sheet().getByText('b.png')).toBeDefined();
    expect(sheet().queryByRole('radio', { hidden: true })).toBeNull();
    expect(finish).toBeDefined();

    press('Cancel');
    await waitFor(() => expect(useToast.getState().current?.message).toBe('1 of 3 saved'));
    expect(engine.processImage).toHaveBeenCalledTimes(2);
    expect(await names()).toEqual(['a (edited).jpg', 'a.jpg', 'b.png', 'c.heic', 'Plan']);
    expect(open()).toBe(false);
  });

  it('stops when the sheet is put away', async () => {
    engine.processImage.mockImplementation(
      (_blob, _edits, _output, signal: AbortSignal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () =>
            reject(new DOMException('The operation was aborted.', 'AbortError')),
          );
        }),
    );
    await openBatch();
    press('Convert');
    await waitFor(() => expect(engine.processImage).toHaveBeenCalledTimes(1));
    const signal = engine.processImage.mock.calls[0]![3] as AbortSignal;

    act(() => document.querySelector('dialog')!.close());
    await waitFor(() => expect(signal.aborted).toBe(true));
    expect(engine.processImage).toHaveBeenCalledTimes(1);
  });

  it('lists the files that failed, each with its reason, after saving the rest', async () => {
    engine.processImage
      .mockResolvedValueOnce(made())
      .mockRejectedValueOnce(new ImageError('unsupported'));
    await openBatch();
    press('Convert');

    await waitFor(() => expect(heading()).toBe('2 of 3 saved'));
    const failed = sheet().getAllByRole('listitem', { hidden: true });
    expect(failed.map((row) => row.textContent)).toEqual([
      'b.pngImage format not supported on this device.',
    ]);
    expect(await names()).toEqual([
      'a (edited).jpg',
      'a.jpg',
      'b.png',
      'c (edited).jpg',
      'c.heic',
      'Plan',
    ]);
    expect(useToast.getState().current).toBeNull();
    expect(open()).toBe(true);
    press('Done');
    expect(open()).toBe(false);
  });
});
