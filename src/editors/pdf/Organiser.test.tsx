import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useReducer } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PdfDocument } from './engine';
import Organiser from './Organiser';
import { initialPages, organiseReducer, type OrganiseAction } from './organise';

const SIZE = { width: 612, height: 792 };
// Seven across in 800 px, as the grid works it out.
const CELL = (800 - 24) / 7;
const doc = { render: vi.fn(async () => {}) } as unknown as PdfDocument;
const docOf = () => Promise.resolve(doc);
const acted = vi.fn<(action: OrganiseAction, done?: string) => void>();
const captured = vi.fn();
const drawImage = vi.fn();

beforeAll(() => {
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
  HTMLElement.prototype.setPointerCapture = function (this: HTMLElement) {
    captured(this);
  };
  // Nothing is drawn here; what would be drawn is still asked for.
  HTMLCanvasElement.prototype.getContext = (() => ({
    drawImage,
  })) as unknown as HTMLCanvasElement['getContext'];
});

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

function Host({ count }: { count: number }) {
  const [state, dispatch] = useReducer(organiseReducer, count, initialPages);
  return (
    <Organiser
      state={state}
      act={(action, done) => {
        acted(action, done);
        dispatch(action);
      }}
      sizeOf={() => SIZE}
      docOf={docOf}
      nameOf={() => undefined}
      busy={false}
    />
  );
}

const tile = (page: number) => screen.getByRole('button', { name: new RegExp(`^Page ${page}\\b`) });
const order = () =>
  [...document.querySelectorAll<HTMLElement>('[data-key]')]
    .sort((a, b) => Number(a.textContent) - Number(b.textContent))
    .map((one) => Number(one.dataset.key) + 1);
/** The middle of where a page stands in the first row. */
const over = (page: number) => ({ clientX: 12 + (page - 0.5) * CELL, clientY: 60 });
const mouse = { pointerId: 1, pointerType: 'mouse', button: 0 };
const moves = () => acted.mock.calls.filter(([action]) => action.type === 'move');

describe('Organiser', () => {
  it('names each page by its place among them, and says which are selected', () => {
    render(<Host count={9} />);
    expect(tile(3).getAttribute('aria-label')).toBe('Page 3 of 9');
    expect(tile(3).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(tile(3));
    expect(tile(3).getAttribute('aria-pressed')).toBe('true');
  });

  it('moves a page that is dragged, to where it is let go', () => {
    render(<Host count={9} />);
    fireEvent.pointerDown(tile(1), { ...mouse, buttons: 1, ...over(1) });
    fireEvent.pointerMove(tile(1), { ...mouse, buttons: 1, ...over(3) });
    fireEvent.pointerMove(tile(3), { ...mouse, buttons: 1, clientX: 12 + 3 * CELL, clientY: 60 });
    fireEvent.pointerUp(tile(3), mouse);
    expect(moves()).toEqual([[{ type: 'move', keys: [0], to: 3 }, 'Moved']]);
    expect(order().slice(0, 4)).toEqual([2, 3, 1, 4]);
  });

  it.each([
    ['let go where nothing hears it', () => {}],
    ['let go outside the pages', () => fireEvent.pointerUp(window, mouse)],
    ['cancelled', () => fireEvent.pointerCancel(window, mouse)],
    ['left behind with the window', () => fireEvent.blur(window)],
  ])('moves nothing after a press that was %s', (_how, release) => {
    render(<Host count={9} />);
    // Pressed near the edge, and gone before the move was far enough to be a drag.
    fireEvent.pointerDown(tile(1), { ...mouse, buttons: 1, ...over(1) });
    release();

    // Nothing is held: the pointer only passes over the pages, and one is clicked.
    fireEvent.pointerMove(tile(5), { ...mouse, buttons: 0, ...over(5) });
    fireEvent.pointerMove(tile(8), { ...mouse, buttons: 0, clientX: 12 + 7 * CELL, clientY: 60 });
    fireEvent.pointerDown(tile(8), { ...mouse, buttons: 1, ...over(8) });
    fireEvent.pointerUp(tile(8), mouse);
    fireEvent.click(tile(8));

    expect(moves()).toEqual([]);
    expect(order()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(tile(8).getAttribute('aria-pressed')).toBe('true');
  });

  it('picks up the page that was pressed, however fast the pointer has left it', async () => {
    render(<Host count={9} />);
    await waitFor(() => expect(tile(2).querySelector('canvas')).toBeTruthy());
    const pressed = tile(1);

    fireEvent.pointerDown(pressed, { ...mouse, buttons: 1, ...over(1) });
    // The first move heard is already over the next page.
    fireEvent.pointerMove(tile(2), { ...mouse, buttons: 1, ...over(2) });

    expect(captured).toHaveBeenCalledWith(pressed);
    expect(pressed.className).toContain('opacity-40');
    expect(tile(2).className).not.toContain('opacity-40');
    expect(drawImage.mock.calls[0]![0]).toBe(pressed.querySelector('canvas'));
  });

  it('puts a held page back when the window is left', () => {
    render(<Host count={9} />);
    fireEvent.pointerDown(tile(1), { ...mouse, buttons: 1, ...over(1) });
    fireEvent.pointerMove(tile(1), { ...mouse, buttons: 1, ...over(4) });
    expect(tile(1).className).toContain('opacity-40');

    fireEvent.blur(window);
    expect(tile(1).className).not.toContain('opacity-40');
    expect(moves()).toEqual([]);
  });
});
