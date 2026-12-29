import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Size } from './engine';
import MarkLayer from './MarkLayer';
import { toMarks, type Placed } from './markup';
import { MarkupContext, useMarkup } from './useMarkup';

vi.mock('../../platform', () => ({ pickFiles: vi.fn() }));

const PAGE = { width: 600, height: 800 };
const said = vi.fn();
let marks: ReturnType<typeof useMarkup>;

interface HostProps {
  view?: number;
  size?: Size;
  page?: number;
  live?: boolean;
  initial?: Placed[];
}

function Host({ view = 1, size = PAGE, page = 0, live = true, initial }: HostProps) {
  const now = useMarkup({
    initial,
    busy: false,
    say: said,
    where: () => ({ page: 0, x: 300, y: 400 }),
    pages: [size, size],
    onChange: () => {},
  });
  // For the tests to ask and to act on, as the bar does.
  useEffect(() => {
    marks = now;
  });
  return (
    <MarkupContext value={{ ...now.markup, live }}>
      <MarkLayer page={page} size={size} view={view} />
    </MarkupContext>
  );
}

const layer = () => document.querySelector<HTMLElement>('.pdf-marks')!;
const mark = (id: number) => document.querySelector<HTMLElement>(`[data-mark="${id}"]`)!;
const made = () => toMarks(marks.state.marks);
const choose = (tool: Parameters<typeof marks.choose>[0]) => act(() => marks.choose(tool));

type Where = [number, number];
const at = ([clientX, clientY]: Where, more = {}) => ({
  clientX,
  clientY,
  pointerId: 1,
  button: 0,
  pointerType: 'mouse',
  ...more,
});
/** A press at the first place, through the others, let go at the last. */
function drag(on: Element, [first, ...rest]: Where[], more = {}) {
  fireEvent.pointerDown(on, at(first!, more));
  for (const where of rest) fireEvent.pointerMove(layer(), at(where, more));
  fireEvent.pointerUp(layer(), at(rest.at(-1) ?? first!, more));
}
/** A finger put down and lifted where it was. */
function tap(on: Element, where: Where) {
  const finger = { pointerType: 'touch' };
  fireEvent.pointerDown(on, at(where, finger));
  fireEvent.pointerUp(layer(), at(where, finger));
  fireEvent.click(on, at(where, finger));
}

const RECT: Placed = {
  id: 1,
  type: 'shape',
  page: 0,
  shape: 'rect',
  x: 100,
  y: 200,
  width: 80,
  height: 40,
  stroke: '#d92d20',
  strokeWidth: 2,
};
const TEXT: Placed = {
  id: 2,
  type: 'text',
  page: 0,
  x: 50,
  y: 60,
  text: 'Hi',
  size: 12,
  color: '#111111',
};

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe('drawing', () => {
  it('makes one line of a stroke, where it was drawn on the page', () => {
    render(<Host />);
    choose('draw');
    drag(layer(), [
      [100, 100],
      [150, 160],
      [150.2, 160.2],
      [200, 100],
    ]);
    expect(made()).toEqual([
      {
        type: 'ink',
        page: 0,
        points: [
          [
            [100, 100],
            [150, 160],
            [200, 100],
          ],
        ],
        width: 2,
        color: '#111111',
      },
    ]);
    // The pen stays in hand for the next stroke, and the line is not picked up.
    expect(marks.tool).toBe('draw');
    expect(marks.state.selected).toBeUndefined();
    expect(said).toHaveBeenLastCalledWith('Drawn');
  });

  it('draws the same line at any zoom, and on the page it is laid over', () => {
    render(<Host view={2} page={1} />);
    choose('draw');
    drag(layer(), [
      [100, 100],
      [300, 500],
    ]);
    expect(made()[0]).toMatchObject({
      page: 1,
      points: [
        [
          [50, 50],
          [150, 250],
        ],
      ],
    });
  });

  it('draws on a turned page as it is shown, and never past its edge', () => {
    render(<Host size={{ width: 800, height: 600 }} />);
    choose('draw');
    drag(layer(), [
      [700, 100],
      [900, 700],
    ]);
    expect(made()[0]).toMatchObject({
      points: [
        [
          [700, 100],
          [800, 600],
        ],
      ],
    });
  });

  it('makes a dot of a tap', () => {
    render(<Host />);
    choose('draw');
    drag(layer(), [[40, 50]]);
    expect(made()[0]).toMatchObject({ type: 'ink', points: [[[40, 50]]] });
  });

  it('shows the line while it is drawn, and only then', () => {
    render(<Host />);
    choose('draw');
    fireEvent.pointerDown(layer(), at([10, 10]));
    fireEvent.pointerMove(layer(), at([60, 60]));
    expect(layer().querySelector('[aria-hidden] path')!.getAttribute('d')).toBe('M10 10L60 60');
    expect(made()).toEqual([]);
    fireEvent.pointerUp(layer(), at([60, 60]));
    expect(layer().querySelector('.pdf-mark[aria-hidden]')).toBeNull();
    expect(mark(1).querySelector('path')!.getAttribute('d')).toBe('M10 10L60 60');
  });

  it('lets go of the stroke when a second finger comes down', () => {
    render(<Host />);
    choose('draw');
    const finger = { pointerType: 'touch' };
    fireEvent.pointerDown(layer(), at([10, 10], finger));
    fireEvent.pointerMove(layer(), at([60, 60], finger));
    fireEvent.touchStart(document, { touches: [{}, {}] });
    fireEvent.pointerUp(layer(), at([60, 60], finger));
    expect(made()).toEqual([]);
    expect(layer().querySelector('.pdf-mark')).toBeNull();

    // One finger alone is not two.
    fireEvent.pointerDown(layer(), at([10, 10], finger));
    fireEvent.touchStart(document, { touches: [{}] });
    fireEvent.pointerMove(layer(), at([60, 60], finger));
    // Nor is its stroke another pointer's to end or to bend.
    fireEvent.pointerMove(layer(), at([300, 300], { ...finger, pointerId: 2 }));
    fireEvent.pointerUp(layer(), at([300, 300], { ...finger, pointerId: 2 }));
    expect(made()).toEqual([]);
    fireEvent.pointerUp(layer(), at([60, 60], finger));
    expect(made()).toHaveLength(1);
    expect(made()[0]).toMatchObject({
      points: [
        [
          [10, 10],
          [60, 60],
        ],
      ],
    });

    // A second pointer on the page ends the stroke too.
    fireEvent.pointerDown(layer(), at([10, 10], finger));
    fireEvent.pointerDown(layer(), at([90, 90], { ...finger, pointerId: 2 }));
    fireEvent.pointerUp(layer(), at([10, 10], finger));
    expect(made()).toHaveLength(1);
  });

  it('does nothing without a tool, with another button, or where marks are only shown', () => {
    const { rerender } = render(<Host />);
    drag(layer(), [
      [10, 10],
      [60, 60],
    ]);
    choose('draw');
    drag(
      layer(),
      [
        [10, 10],
        [60, 60],
      ],
      { button: 2 },
    );
    expect(made()).toEqual([]);
    rerender(<Host live={false} />);
    drag(layer(), [
      [10, 10],
      [60, 60],
    ]);
    expect(made()).toEqual([]);
    expect(layer().dataset.live).toBeUndefined();
    expect(layer().dataset.tool).toBeUndefined();
  });

  it('says which tool is in hand, for one finger to draw with it', () => {
    render(<Host />);
    expect(layer().dataset.tool).toBeUndefined();
    choose('highlight');
    expect(layer().dataset).toMatchObject({ tool: 'highlight', live: 'true' });
  });
});

describe('highlighting and shapes', () => {
  it('highlights what is dragged over, and goes on highlighting', () => {
    render(<Host />);
    choose('highlight');
    drag(layer(), [
      [200, 120],
      [80, 100],
    ]);
    expect(made()).toEqual([
      {
        type: 'highlight',
        page: 0,
        rects: [{ x: 80, y: 100, width: 120, height: 20 }],
        color: '#ffe866',
      },
    ]);
    expect(marks.tool).toBe('highlight');
    expect(marks.state.selected).toBeUndefined();
    expect(mark(1).style.mixBlendMode).toBe('multiply');
  });

  it('makes one shape, in hand to be put right', () => {
    render(<Host />);
    choose('shape');
    drag(layer(), [
      [100, 100],
      [180, 160],
    ]);
    expect(made()).toEqual(toMarks([{ ...RECT, y: 100, height: 60 }]));
    expect(marks.tool).toBeUndefined();
    expect(marks.state.selected).toBe(1);
    expect(mark(1).getAttribute('aria-pressed')).toBe('true');
    expect(mark(1).querySelectorAll('[data-handle]')).toHaveLength(4);
  });

  it('makes the shape that was chosen', () => {
    render(<Host />);
    choose('shape');
    act(() => marks.setShape('arrow'));
    drag(layer(), [
      [100, 100],
      [40, 160],
    ]);
    expect(made()[0]).toMatchObject({ shape: 'arrow', x: 100, y: 100, width: -60, height: 60 });
    expect(mark(1).querySelectorAll('[data-handle]')).toHaveLength(2);
  });

  it('takes a slip of the finger for nothing', () => {
    render(<Host />);
    for (const tool of ['shape', 'highlight'] as const) {
      choose(tool);
      drag(layer(), [
        [100, 100],
        [102, 101],
      ]);
      drag(layer(), [[100, 100]]);
    }
    expect(made()).toEqual([]);
  });
});

describe('text', () => {
  const field = () => screen.queryByRole<HTMLTextAreaElement>('textbox', { name: 'Text' });

  it('is typed where the page was tapped, and becomes a mark when it is left', () => {
    render(<Host />);
    choose('text');
    tap(layer(), [100, 200]);
    expect(document.activeElement).toBe(field());
    expect(made()).toEqual([]);
    fireEvent.change(field()!, { target: { value: 'Paid\nin full  ' } });
    fireEvent.blur(field()!);
    expect(field()).toBeNull();
    const [written] = made();
    expect(written).toMatchObject({
      type: 'text',
      page: 0,
      x: 100,
      text: 'Paid\nin full',
      size: 14,
      color: '#111111',
    });
    // The tap is the middle of the first line.
    expect((written as { y: number }).y).toBeCloseTo(200 - (14 * 1.406) / 2);
    expect(marks.state.selected).toBe(1);
    expect(marks.tool).toBeUndefined();
    expect(mark(1).textContent).toBe('Paid\nin full');
    expect(said).toHaveBeenLastCalledWith('Text added');
  });

  it('is placed by the page, not by the screen', () => {
    render(<Host view={0.5} />);
    choose('text');
    tap(layer(), [100, 200]);
    fireEvent.change(field()!, { target: { value: 'x' } });
    fireEvent.blur(field()!);
    expect(made()[0]).toMatchObject({ x: 200 });
    expect((made()[0] as { y: number }).y).toBeCloseTo(400 - (14 * 1.406) / 2);
  });

  it('leaves room to write in at the edges', () => {
    render(<Host />);
    choose('text');
    tap(layer(), [600, 800]);
    fireEvent.change(field()!, { target: { value: 'x' } });
    fireEvent.blur(field()!);
    const { x, y } = made()[0] as { x: number; y: number };
    expect(x).toBe(600 - 28);
    expect(y).toBeCloseTo(800 - 14 * 1.406);
  });

  it('that was never typed is no mark, and the tool stays for another tap', () => {
    render(<Host />);
    choose('text');
    tap(layer(), [100, 200]);
    fireEvent.change(field()!, { target: { value: '   ' } });
    fireEvent.blur(field()!);
    expect(made()).toEqual([]);
    expect(marks.state.past).toEqual([]);
    expect(marks.tool).toBe('text');
  });

  it('is kept when Escape ends the typing', () => {
    render(<Host />);
    choose('text');
    tap(layer(), [100, 200]);
    fireEvent.change(field()!, { target: { value: 'Kept' } });
    fireEvent.keyDown(field()!, { key: 'a' });
    expect(field()).not.toBeNull();
    fireEvent.keyDown(field()!, { key: 'Escape' });
    expect(field()).toBeNull();
    expect(made()[0]).toMatchObject({ text: 'Kept' });
  });

  it('is typed again in place: by a second press, or with the text tool', () => {
    render(<Host initial={[TEXT]} />);
    drag(mark(2), [[55, 65]]);
    expect(marks.state.selected).toBe(2);
    expect(field()).toBeNull();
    drag(mark(2), [[55, 65]]);
    expect(field()!.value).toBe('Hi');
    // The mark is not shown twice while it is typed.
    expect(mark(2)).toBeNull();
    fireEvent.change(field()!, { target: { value: 'Hello' } });
    fireEvent.blur(field()!);
    expect(made()).toEqual(toMarks([{ ...TEXT, text: 'Hello' }]));
    expect(marks.state.past).toHaveLength(1);

    choose('text');
    tap(mark(2), [55, 65]);
    expect(field()!.value).toBe('Hello');
    fireEvent.change(field()!, { target: { value: '' } });
    fireEvent.blur(field()!);
    // Emptied, it is a mark no longer.
    expect(made()).toEqual([]);
    expect(said).toHaveBeenLastCalledWith('Deleted');
  });

  it('changes colour and size while it is typed, as the next text will have them', () => {
    render(<Host />);
    choose('text');
    tap(layer(), [100, 200]);
    fireEvent.change(field()!, { target: { value: 'Red' } });
    act(() => marks.setColour('#d92d20'));
    act(() => marks.setWeight(1));
    expect(field()!.value).toBe('Red');
    expect(marks.options).toMatchObject({ color: '#d92d20', weight: { value: 18, of: 'size' } });
    fireEvent.blur(field()!);
    expect(made()[0]).toMatchObject({ text: 'Red', color: '#d92d20', size: 18 });
    expect(marks.styles.text).toEqual({ color: '#d92d20', size: 18 });
  });
});

describe('a mark in hand', () => {
  it('is selected by a tap, and let go by a tap beside it', () => {
    render(<Host initial={[RECT, TEXT]} />);
    // A finger that comes down on a mark may be scrolling: nothing yet.
    fireEvent.pointerDown(mark(1), at([120, 220], { pointerType: 'touch' }));
    expect(marks.state.selected).toBeUndefined();
    tap(mark(1), [120, 220]);
    expect(marks.state.selected).toBe(1);
    expect(mark(1).getAttribute('aria-pressed')).toBe('true');
    expect(mark(2).getAttribute('aria-pressed')).toBe('false');
    tap(layer(), [500, 700]);
    expect(marks.state.selected).toBeUndefined();
    expect(marks.state.past).toEqual([]);
  });

  it('is moved by a drag, as far on the page as the finger went on the screen', () => {
    render(<Host initial={[RECT]} view={2} />);
    drag(mark(1), [
      [300, 500],
      [340, 440],
    ]);
    expect(made()[0]).toMatchObject({ x: 120, y: 170, width: 80, height: 40 });
    expect(marks.state.selected).toBe(1);
    expect(said).toHaveBeenLastCalledWith('Moved');
    act(() => marks.act({ type: 'undo' }));
    expect(made()[0]).toMatchObject({ x: 100, y: 200 });
  });

  it('is shown where it is dragged to, and stays on the page', () => {
    render(<Host initial={[RECT]} />);
    fireEvent.pointerDown(mark(1), at([120, 220]));
    fireEvent.pointerMove(layer(), at([2000, 2000]));
    expect(mark(1).style.left).toBe('520px');
    expect(mark(1).style.top).toBe('760px');
    // Nothing is changed until it is let go.
    expect(marks.state.past).toEqual([]);
    fireEvent.pointerUp(layer(), at([2000, 2000]));
    expect(made()[0]).toMatchObject({ x: 520, y: 760 });
    expect(marks.state.past).toHaveLength(1);
  });

  it('is not moved by a press that hardly moves, nor by a drag that is cancelled', () => {
    render(<Host initial={[RECT]} />);
    drag(mark(1), [
      [120, 220],
      [121, 221],
    ]);
    expect(made()[0]).toMatchObject({ x: 100, y: 200 });
    fireEvent.pointerDown(mark(1), at([120, 220]));
    fireEvent.pointerMove(layer(), at([300, 300]));
    fireEvent.pointerCancel(layer(), at([300, 300]));
    fireEvent.pointerUp(layer(), at([300, 300]));
    expect(made()[0]).toMatchObject({ x: 100, y: 200 });
    expect(marks.state.past).toEqual([]);
    expect(mark(1).style.left).toBe('100px');
  });

  it('is sized by its handles once it is selected', () => {
    render(<Host initial={[RECT]} />);
    expect(mark(1).querySelector('[data-handle]')).toBeNull();
    tap(mark(1), [120, 220]);
    const handle = mark(1).querySelector('[data-handle="se"]')!;
    expect((handle as HTMLElement).style.left).toBe('80px');
    expect((handle as HTMLElement).style.top).toBe('40px');
    drag(handle, [
      [180, 240],
      [300, 300],
    ]);
    expect(made()[0]).toMatchObject({ x: 100, y: 200, width: 200, height: 100 });
    expect(said).toHaveBeenLastCalledWith('Resized');
    act(() => marks.act({ type: 'undo' }));
    expect(made()[0]).toMatchObject({ width: 80, height: 40 });
  });

  it('is not picked up by a pen that goes over it', () => {
    render(<Host initial={[RECT]} />);
    choose('draw');
    drag(mark(1), [
      [120, 220],
      [160, 230],
    ]);
    expect(marks.state.selected).toBeUndefined();
    expect(made()).toHaveLength(2);
    expect(made()[0]).toMatchObject({ x: 100, y: 200 });
    expect(mark(1).tabIndex).toBe(-1);
  });

  it('is moved, selected and deleted from the keyboard', () => {
    render(<Host initial={[RECT, TEXT]} />);
    expect(mark(1).getAttribute('role')).toBe('button');
    expect(mark(1).getAttribute('aria-label')).toBe('Rectangle');
    expect(mark(2).getAttribute('aria-label')).toBe('Text: Hi');
    expect(mark(1).tabIndex).toBe(0);
    fireEvent.keyDown(mark(1), { key: 'Enter' });
    expect(marks.state.selected).toBe(1);
    fireEvent.keyDown(mark(1), { key: 'ArrowRight' });
    fireEvent.keyDown(mark(1), { key: 'ArrowDown', shiftKey: true });
    expect(made()[0]).toMatchObject({ x: 101, y: 210 });
    fireEvent.keyDown(mark(1), { key: 'ArrowLeft', shiftKey: true });
    fireEvent.keyDown(mark(1), { key: 'ArrowUp' });
    expect(made()[0]).toMatchObject({ x: 91, y: 209 });
    // Other keys are the page's.
    expect(fireEvent.keyDown(mark(1), { key: 'PageDown' })).toBe(true);
    expect(fireEvent.keyDown(mark(1), { key: 'ArrowUp' })).toBe(false);
    fireEvent.keyDown(mark(1), { key: 'Delete' });
    expect(made()).toHaveLength(1);
    expect(made()[0]).toMatchObject({ type: 'text' });
    fireEvent.keyDown(mark(2), { key: 'Backspace' });
    expect(made()).toEqual([]);
  });

  it('shows only the marks of its own page', () => {
    render(<Host initial={[RECT, { ...TEXT, page: 1 }]} page={1} />);
    expect(mark(1)).toBeNull();
    expect(mark(2).textContent).toBe('Hi');
  });
});
