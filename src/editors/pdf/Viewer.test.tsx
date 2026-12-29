import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createRef, type ComponentType } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useToast } from '../../ui/toast';
import type { PdfDocument, PdfLink, TextItem } from './engine';
import type { Found, Hit } from './find';
import { layoutPages } from './layout';
import type { LayerProps } from './PageView';
import Viewer, { type ViewerHandle } from './Viewer';

vi.mock('./measure', () => ({ naturalWidth: (text: string) => text.length / 2 }));
const platform = vi.hoisted(() => ({ openExternal: vi.fn() }));
vi.mock('../../platform/open', () => platform);

const SIZE = { width: 612, height: 792 };
const VIEW = { width: 800, height: 600 };
/** As wide as the view lets a page be. */
const FIT = VIEW.width - 24;
const RECT = { x: 10, y: 10, width: 50, height: 12 };
const onPage = vi.fn();
const onZoom = vi.fn();

const run = (text: string, x: number, y: number, endOfLine = true): TextItem => ({
  text,
  x,
  y,
  width: text.length * 6,
  height: 12,
  angle: 0,
  dir: 'ltr',
  endOfLine,
});

function fakeDoc(
  count: number,
  texts: Record<number, TextItem[]> = {},
  links: Record<number, PdfLink[]> = {},
) {
  return {
    info: { pages: Array.from({ length: count }, () => SIZE) },
    render: vi.fn(async () => {}),
    text: vi.fn(async (page: number) => texts[page] ?? []),
    links: vi.fn(async (page: number) => links[page] ?? []),
  } as unknown as PdfDocument;
}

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
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get: () => VIEW.width });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { get: () => VIEW.height });
});

beforeEach(() => {
  vi.clearAllMocks();
  useToast.setState({ current: null });
});
afterEach(cleanup);

interface Looking {
  hits?: (Hit[] | undefined)[];
  current?: Found | null;
  asked?: number;
  layer?: ComponentType<LayerProps>;
}

function show(doc: PdfDocument, looking: Looking = {}) {
  const handle = createRef<ViewerHandle>();
  const viewer = (now: Looking) => (
    <div>
      <button type="button">Compress</button>
      <Viewer
        ref={handle}
        doc={doc}
        name="Report.pdf"
        active
        onPage={onPage}
        onZoom={onZoom}
        onFind={() => {}}
        {...now}
      />
    </div>
  );
  const view = render(viewer(looking));
  const scroller = screen.getByRole('region');
  return {
    handle: handle.current!,
    scroller,
    layout: layoutPages(doc.info.pages, FIT),
    look: (now: Looking) => view.rerender(viewer(now)),
    /** As the browser tells of a scroll, and the frame after it. */
    scrolled: async () => {
      fireEvent.scroll(scroller);
      await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    },
  };
}

const currentMark = () => document.querySelector<HTMLElement>('.pdf-hit[data-current]');

describe('going to a page', () => {
  it('puts its top at the top, kept within the document', async () => {
    const { handle, scroller, layout, scrolled } = show(fakeDoc(40));
    act(() => handle.goTo(24));
    expect(scroller.scrollTop).toBe(layout.tops[24]! - 6);
    await scrolled();
    expect(onPage).toHaveBeenLastCalledWith(24);
    expect(handle.page()).toBe(24);
    // And that page is the one drawn there.
    expect(screen.getByRole('group', { name: 'Page 25' })).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Page 1' })).toBeNull();

    act(() => handle.goTo(999));
    expect(scroller.scrollTop).toBe(layout.tops[39]! - 6);
    act(() => handle.goTo(-3));
    expect(scroller.scrollTop).toBe(layout.tops[0]! - 6);
  });
});

describe('links', () => {
  it('are opened outside the app or lead to a page, and never take the app anywhere', async () => {
    const complaints = vi.spyOn(console, 'error').mockImplementation(() => {});
    const opened = vi.spyOn(window, 'open').mockImplementation(() => null);
    const before = location.href;
    const links = {
      0: [
        { rect: RECT, url: 'https://example.com/a' },
        { rect: RECT, url: 'javascript:alert(1)' },
        { rect: RECT, url: 'mailto:100%@example.com' },
        { rect: RECT, page: 30 },
      ],
    };
    const { scroller, layout } = show(fakeDoc(40, {}, links));
    const shown = await screen.findAllByRole('button', { name: /^Link: / });
    expect(shown).toHaveLength(3);
    expect(scroller.querySelector('a, [href]')).toBeNull();

    fireEvent.click(shown[0]!);
    fireEvent.click(shown[1]!);
    expect(platform.openExternal.mock.calls).toEqual([
      ['https://example.com/a'],
      ['mailto:100%@example.com'],
    ]);
    fireEvent.click(shown[2]!);
    expect(scroller.scrollTop).toBe(layout.tops[30]! - 6);
    expect(platform.openExternal).toHaveBeenCalledTimes(2);

    // Nothing but that one way out: no window opened here, and this one stays where it is.
    expect(opened).not.toHaveBeenCalled();
    expect(location.href).toBe(before);
    expect(complaints.mock.calls.flat().join(' ')).not.toMatch(/navigation/i);
    complaints.mockRestore();
    opened.mockRestore();
  });
});

describe('the match looked at', () => {
  // Low on page 21, and far to the right.
  const texts = { 20: [run('the okapi', 500, 700)] };
  const hit = () => [{ start: 4, end: 9 }];
  const pages = (inner = hit()) => {
    const all: (Hit[] | undefined)[] = new Array(40);
    all[20] = inner;
    all[5] = hit();
    return all;
  };

  it('is brought into view when it becomes the one, and not again as results come in', async () => {
    const { scroller, layout, look, scrolled } = show(fakeDoc(40, texts));
    look({ hits: pages(), current: { page: 20, hit: 0 }, asked: 0 });
    // First its page, which is not drawn yet.
    expect(scroller.scrollTop).toBe(layout.tops[20]! - 6);
    await scrolled();
    await waitFor(() => expect(currentMark()).toBeTruthy());
    const at = layout.tops[20]! + parseFloat(currentMark()!.style.top) - VIEW.height / 3;
    // The mark is drawn before it has said where it is.
    await waitFor(() => expect(scroller.scrollTop).toBeCloseTo(at, 1));

    // Reading on while the search still runs: each of its results is a new list.
    const away = layout.tops[20]! - 80;
    scroller.scrollTop = away;
    await scrolled();
    look({ hits: pages(), current: { page: 20, hit: 0 }, asked: 0 });
    look({ hits: pages(hit()), current: { page: 20, hit: 0 }, asked: 0 });
    await scrolled();
    expect(scroller.scrollTop).toBe(away);

    // Asked for again, though it is the same one.
    look({ hits: pages(), current: { page: 20, hit: 0 }, asked: 1 });
    await waitFor(() => expect(scroller.scrollTop).toBeCloseTo(at, 1));

    // And the next, on a page far from here.
    look({ hits: pages(), current: { page: 5, hit: 0 }, asked: 2 });
    expect(scroller.scrollTop).toBe(layout.tops[5]! - 6);
  });

  it('is brought in from the side when the page is wider than the view', async () => {
    const { handle, scroller, look, scrolled } = show(fakeDoc(40, texts));
    look({ hits: pages(), current: { page: 20, hit: 0 }, asked: 0 });
    await scrolled();
    await waitFor(() => expect(currentMark()).toBeTruthy());

    for (let i = 0; i < 3; i++) act(() => handle.zoomBy(1));
    await scrolled();
    await waitFor(() => expect(currentMark()).toBeTruthy());
    // Zooming alone asks for nothing: the view stays about what was in its middle.
    const zoomed = scroller.scrollLeft;

    look({ hits: pages(), current: { page: 20, hit: 0 }, asked: 1 });
    const mark = currentMark()!;
    const page = mark.closest<HTMLElement>('.pdf-page')!;
    const at = parseFloat(page.style.left) + parseFloat(mark.style.left);
    expect(at).toBeGreaterThan(VIEW.width);
    await waitFor(() => expect(scroller.scrollLeft).toBeCloseTo(at - VIEW.width / 3, 1));
    expect(scroller.scrollLeft).not.toBeCloseTo(zoomed, 0);
  });
});

describe('select all, and copy', () => {
  it('takes the text of the pages, as it reads, and nothing of the screen around them', async () => {
    const texts = { 0: [run('First line', 50, 100), run('Second line', 50, 120)] };
    const { scroller } = show(fakeDoc(2, texts));
    await screen.findByText('Second line');

    const taken = fireEvent.keyDown(scroller, { key: 'a', ctrlKey: true });
    // The browser's own select-all, which would take the tools too, is not left to run.
    expect(taken).toBe(false);
    const selection = document.getSelection()!;
    expect(selection.toString()).toContain('First line');
    expect(selection.toString()).not.toContain('Compress');

    const setData = vi.fn();
    fireEvent.copy(scroller, { clipboardData: { setData } });
    expect(setData).toHaveBeenCalledWith('text/plain', 'First line\nSecond line');
    // Every page there is was drawn, and taken.
    expect(useToast.getState().current).toBeNull();
  });

  it('says that only the pages drawn were taken, when there are more', async () => {
    const { scroller } = show(fakeDoc(40, { 0: [run('First line', 50, 100)] }));
    const line = await screen.findByText('First line');
    const copy = () => fireEvent.copy(scroller, { clipboardData: { setData: vi.fn() } });

    // A stretch picked by hand is all that was wanted of it.
    document.getSelection()!.selectAllChildren(line);
    copy();
    expect(useToast.getState().current).toBeNull();

    fireEvent.keyDown(scroller, { key: 'a', ctrlKey: true });
    copy();
    expect(useToast.getState().current?.message).toBe('Copied visible pages');
  });
});

describe('what is laid over the pages', () => {
  it('is given each page that is drawn, at the size it is shown', () => {
    const Layer = vi.fn(({ page }: LayerProps) => <i data-over={page} />);
    show(fakeDoc(40), { layer: Layer });
    const over = [...document.querySelectorAll('[data-over]')];
    // Only the pages that are drawn: a long file has no more of them for it.
    expect(over.length).toBeGreaterThan(0);
    expect(over.length).toBe(screen.getAllByRole('group', { name: /^Page \d+$/ }).length);
    expect(Layer.mock.calls[0]![0]).toEqual({ page: 0, size: SIZE, view: FIT / SIZE.width });
    expect(over[0]!.closest('[role="group"]')).toBe(screen.getByRole('group', { name: 'Page 1' }));
  });

  it('is told the middle of what is seen, as a place on a page', () => {
    const { handle, layout } = show(fakeDoc(40));
    const scale = FIT / SIZE.width;
    const middle = (page: number, top: number) => ({
      page,
      x: expect.closeTo(SIZE.width / 2, 3),
      y: expect.closeTo((top + VIEW.height / 2 - layout.tops[page]!) / scale, 3),
    });
    expect(handle.centre()).toEqual(middle(0, 0));
    // A page is gone to with a little of the gap over it showing.
    act(() => handle.goTo(24));
    expect(handle.centre()).toEqual(middle(24, layout.tops[24]! - 6));
  });
});

describe('two fingers', () => {
  const finger = (clientX: number, clientY: number) => ({ clientX, clientY });

  it('carry the pages with them, and one finger is left to the page', () => {
    const { scroller } = show(fakeDoc(40));
    const scrollBy = vi.fn();
    scroller.scrollBy = scrollBy;

    // One finger is the browser's own scroll, or the pen's: nothing is done with it here.
    fireEvent.touchStart(scroller, { touches: [finger(100, 300)] });
    expect(fireEvent.touchMove(scroller, { touches: [finger(100, 250)] })).toBe(true);
    expect(scrollBy).not.toHaveBeenCalled();

    fireEvent.touchStart(scroller, { touches: [finger(100, 300), finger(200, 300)] });
    expect(fireEvent.touchMove(scroller, { touches: [finger(110, 260), finger(210, 260)] })).toBe(
      false,
    );
    expect(scrollBy).toHaveBeenLastCalledWith(-10, 40);
    fireEvent.touchMove(scroller, { touches: [finger(110, 230), finger(210, 230)] });
    expect(scrollBy).toHaveBeenLastCalledWith(0, 30);

    // One of them lifted: the other does not go on carrying.
    fireEvent.touchEnd(scroller, { touches: [finger(110, 230)] });
    fireEvent.touchMove(scroller, { touches: [finger(110, 100)] });
    expect(scrollBy).toHaveBeenCalledTimes(2);
  });
});
