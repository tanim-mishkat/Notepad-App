import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../db';
import { useToast } from '../../ui/toast';
import type { Signature } from './markup';
import * as kept from './signature';
import SignSheet from './SignSheet';

const onClose = vi.fn();
const onPlace = vi.fn();

beforeAll(() => {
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
  vi.restoreAllMocks();
  useToast.setState({ current: null });
  await db.meta.clear();
});

afterEach(cleanup);

const OLD: Signature = {
  strokes: [
    [
      [0, 0],
      [80, 30],
    ],
  ],
  width: 80,
  height: 30,
  pen: 2.5,
};

const pad = () => document.querySelector<HTMLElement>('.pdf-sign')!;
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const at = (clientX: number, clientY: number, pointerId = 1) => ({
  clientX,
  clientY,
  pointerId,
  button: 0,
});
/** One stroke on the pad, which is at the corner of the screen here. */
function stroke(points: [number, number][], pointerId = 1) {
  const [first, ...rest] = points;
  fireEvent.pointerDown(pad(), at(...first!, pointerId));
  for (const point of rest) fireEvent.pointerMove(pad(), at(...point, pointerId));
  fireEvent.pointerUp(pad(), at(...points.at(-1)!, pointerId));
}

/** The sheet, once it knows whether a signature is kept. */
async function shown(sign?: Signature) {
  if (sign) await kept.saveSignature(sign);
  const view = render(<SignSheet open onClose={onClose} onPlace={onPlace} />);
  await screen.findByText(sign ? 'Kept on this device.' : 'Sign here');
  return view;
}

describe('with no signature kept', () => {
  it('offers the pad, and nothing to place or clear until something is written', async () => {
    await shown();
    expect(pad().getAttribute('aria-label')).toBe('Signature pad, empty');
    expect(pad().dataset.pad).toBe('true');
    expect(screen.getByText('Drawn once, then kept on this device.')).toBeTruthy();
    expect([button('Place').disabled, button('Clear').disabled]).toEqual([true, true]);
  });

  it('places what was drawn, cut to the writing, and keeps it for next time', async () => {
    await shown();
    stroke([
      [40, 60],
      [100, 20],
      [140, 80],
    ]);
    stroke([
      [60, 90],
      [120, 90],
    ]);
    expect(pad().getAttribute('aria-label')).toBe('Signature, drawn');
    expect(screen.queryByText('Sign here')).toBeNull();

    fireEvent.click(button('Place'));
    await waitFor(() => expect(onPlace).toHaveBeenCalledTimes(1));
    // Measured from the corner of the writing, not of the pad.
    const sign: Signature = {
      strokes: [
        [
          [0, 40],
          [60, 0],
          [100, 60],
        ],
        [
          [20, 70],
          [80, 70],
        ],
      ],
      width: 100,
      height: 70,
      pen: 2.5,
    };
    expect(onPlace).toHaveBeenCalledWith(sign);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(await kept.loadSignature()).toEqual(sign);
  });

  it('takes away what was drawn with Clear, and keeps nothing', async () => {
    await shown();
    stroke([
      [40, 60],
      [100, 20],
    ]);
    fireEvent.click(button('Clear'));
    expect(pad().getAttribute('aria-label')).toBe('Signature pad, empty');
    expect(button('Place').disabled).toBe(true);
    expect(await kept.loadSignature()).toBeUndefined();
    expect(onPlace).not.toHaveBeenCalled();
  });

  it('draws with one finger: another put down meanwhile writes nothing', async () => {
    await shown();
    fireEvent.pointerDown(pad(), at(10, 10, 1));
    fireEvent.pointerDown(pad(), at(200, 100, 2));
    fireEvent.pointerMove(pad(), at(210, 120, 2));
    fireEvent.pointerMove(pad(), at(50, 30, 1));
    fireEvent.pointerUp(pad(), at(50, 30, 1));
    fireEvent.click(button('Place'));
    await waitFor(() => expect(onPlace).toHaveBeenCalled());
    expect(onPlace.mock.calls[0]![0]).toMatchObject({ width: 40, height: 20 });
    expect(onPlace.mock.calls[0]![0].strokes).toHaveLength(1);
  });

  it('still places a signature that could not be kept, and says so', async () => {
    vi.spyOn(kept, 'saveSignature').mockRejectedValue(new Error('full'));
    await shown();
    stroke([
      [40, 60],
      [100, 20],
    ]);
    fireEvent.click(button('Place'));
    await waitFor(() => expect(onPlace).toHaveBeenCalledTimes(1));
    expect(useToast.getState().current?.message).toBe('Signature not kept for next time');
  });
});

describe('with a signature kept', () => {
  it('offers that one, which cannot be drawn over', async () => {
    await shown(OLD);
    expect(pad().getAttribute('aria-label')).toBe('Your signature');
    expect(pad().dataset.pad).toBeUndefined();
    expect([button('Place').disabled, button('Clear').disabled]).toEqual([false, false]);

    stroke([
      [10, 10],
      [150, 90],
    ]);
    fireEvent.click(button('Place'));
    await waitFor(() => expect(onPlace).toHaveBeenCalledWith(OLD));
    expect(await kept.loadSignature()).toEqual(OLD);
  });

  it('lets it go with Clear, for another to be drawn in its place', async () => {
    await shown(OLD);
    fireEvent.click(button('Clear'));
    await screen.findByText('Sign here');
    expect(await kept.loadSignature()).toBeUndefined();
    expect(button('Place').disabled).toBe(true);

    stroke([
      [20, 20],
      [70, 50],
    ]);
    fireEvent.click(button('Place'));
    await waitFor(() => expect(onPlace).toHaveBeenCalledTimes(1));
    const next = {
      strokes: [
        [
          [0, 0],
          [50, 30],
        ],
      ],
      width: 50,
      height: 30,
      pen: 2.5,
    };
    expect(onPlace).toHaveBeenCalledWith(next);
    expect(await kept.loadSignature()).toEqual(next);
  });

  it('takes anything else that is stored under its name for no signature', async () => {
    await kept.saveSignature({ ...OLD, strokes: [] });
    render(<SignSheet open onClose={onClose} onPlace={onPlace} />);
    await screen.findByText('Sign here');
    expect(button('Place').disabled).toBe(true);
  });
});
