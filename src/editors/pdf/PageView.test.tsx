import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PdfDocument, PdfLink, TextItem } from './engine';
import type { Hit } from './find';
import PageView from './PageView';

// No font is measured here: every character is taken to be as wide as the next.
vi.mock('./measure', () => ({ naturalWidth: (text: string) => text.length / 2 }));

const SIZE = { width: 612, height: 792 };
const RECT = { x: 10, y: 10, width: 50, height: 12 };
const onReveal = vi.fn();
const onLink = vi.fn();

const run = (text: string, x: number, y: number, more: Partial<TextItem> = {}): TextItem => ({
  text,
  x,
  y,
  width: text.length * 10,
  height: 10,
  angle: 0,
  dir: 'ltr',
  endOfLine: false,
  ...more,
});

function fakeDoc(items: TextItem[] = [], links: unknown[] = []) {
  return {
    info: { pages: Array.from({ length: 9 }, () => SIZE) },
    render: vi.fn(async () => {}),
    text: vi.fn(async () => items),
    links: vi.fn(async () => links as PdfLink[]),
  } as unknown as PdfDocument & { render: ReturnType<typeof vi.fn> };
}

interface Shown {
  hits?: Hit[];
  current?: number;
  asked?: number;
  /** Twice the page's own size unless said otherwise. */
  width?: number;
}

const page = (doc: PdfDocument, { hits, current, asked, width = 1224 }: Shown = {}) => (
  <PageView
    doc={doc}
    page={2}
    size={SIZE}
    top={0}
    left={0}
    width={width}
    height={(width * SIZE.height) / SIZE.width}
    sharpWidth={width}
    hits={hits}
    current={current}
    asked={asked}
    onReveal={onReveal}
    onLink={onLink}
  />
);

const marks = () =>
  [...document.querySelectorAll<HTMLElement>('.pdf-hit')].map((mark) => ({
    left: parseFloat(mark.style.left),
    top: parseFloat(mark.style.top),
    width: parseFloat(mark.style.width),
    height: parseFloat(mark.style.height),
    current: mark.dataset.current !== undefined,
  }));

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe('matches on a page', () => {
  // "An okapi here" then, on the same line, "and there".
  const items = [run('An okapi here', 100, 200), run(' and there', 230, 200)];

  it('are marked where their letters are, at the size the page is shown', async () => {
    // "okapi", and "here and" across the two runs.
    const hits = [
      { start: 3, end: 8 },
      { start: 9, end: 17 },
    ];
    render(page(fakeDoc(items), { hits, current: 1 }));
    await waitFor(() => expect(marks()).toHaveLength(3));
    expect(marks()).toEqual([
      { left: 260, top: 400, width: 100, height: 20, current: false },
      // One box a run: the end of the first, the start of the second.
      { left: 380, top: 400, width: 80, height: 20, current: true },
      { left: 460, top: 400, width: 80, height: 20, current: true },
    ]);
  });

  it('start from the right end of a run read right to left', async () => {
    const hebrew = [run('שלום עולם', 100, 200, { dir: 'rtl', width: 90 })];
    render(page(fakeDoc(hebrew), { hits: [{ start: 0, end: 4 }] }));
    await waitFor(() => expect(marks()).toHaveLength(1));
    // Its first four letters of nine are the right-hand four ninths.
    expect(marks()[0]).toMatchObject({ left: 300, width: 80 });
  });

  it('say where the one looked at is once, and again only when it is asked for again', async () => {
    const hits = [{ start: 3, end: 8 }];
    const doc = fakeDoc(items);
    const view = render(page(doc, { hits, current: 0, asked: 0 }));
    await waitFor(() => expect(onReveal).toHaveBeenCalledTimes(1));
    expect(onReveal).toHaveBeenLastCalledWith(2, 0, { x: 260, y: 400, width: 100, height: 20 });

    // Zoomed, or drawn again: it is not asked for.
    view.rerender(page(doc, { hits, current: 0, asked: 0, width: 1836 }));
    expect(onReveal).toHaveBeenCalledTimes(1);

    view.rerender(page(doc, { hits, current: 0, asked: 1, width: 1836 }));
    expect(onReveal).toHaveBeenCalledTimes(2);
    expect(onReveal).toHaveBeenLastCalledWith(2, 0, { x: 390, y: 600, width: 150, height: 30 });
  });
});

describe('links on a page', () => {
  it('are buttons that say where they lead, and hand that on when pressed', async () => {
    const links = [
      { rect: RECT, url: 'https://example.com/a?b=c' },
      { rect: RECT, url: 'mailto:100%@example.com' },
      { rect: RECT, page: 4 },
      // None of these is followed.
      { rect: RECT, url: 'javascript:alert(1)' },
      { rect: RECT, url: 'file:///etc/passwd' },
      { rect: RECT, url: 'data:text/html,<script>alert(1)</script>' },
      { rect: RECT, url: '/relative' },
      { rect: RECT, page: 400 },
    ];
    const { container } = render(page(fakeDoc([], links)));
    const shown = await screen.findAllByRole('button', { name: /^Link: / });
    expect(shown.map((link) => link.getAttribute('aria-label'))).toEqual([
      'Link: example.com',
      'Link: 100%@example.com',
      'Link: Page 5',
    ]);
    // Nothing the browser would follow by itself.
    expect(container.querySelector('a, [href], form, iframe')).toBeNull();

    shown.forEach((link) => fireEvent.click(link));
    expect(onLink.mock.calls.map(([target]) => target)).toEqual([
      { type: 'url', href: 'https://example.com/a?b=c' },
      { type: 'url', href: 'mailto:100%@example.com' },
      { type: 'page', page: 4 },
    ]);
  });

  it('never keep a page from being shown, whatever the file says they are', async () => {
    const odd = [
      null,
      7,
      'text',
      {},
      { rect: null, url: 'https://example.com' },
      { rect: { x: NaN, y: 0, width: 1, height: 1 }, url: 'https://example.com' },
      { rect: RECT, url: 42 },
      { rect: RECT, url: { toString: () => 'https://example.com' } },
      { rect: RECT, url: 'mailto:%E0%A4%A@example.com' },
      { rect: RECT, url: `https://example.com/${'%'.repeat(100_000)}` },
      { rect: RECT, url: 'https://\ud800.example/' },
      { rect: RECT, url: `mailto:${'\udfff%'.repeat(1000)}` },
      { rect: RECT, page: 1.5 },
      { rect: RECT, page: '3' },
      { rect: RECT, url: 'https://example.org/last' },
    ];
    render(page(fakeDoc([run('Still here', 10, 10)], odd)));
    await screen.findByText('Still here');
    const shown = await screen.findAllByRole('button', { name: /^Link: / });
    expect(shown.at(-1)!.getAttribute('aria-label')).toBe('Link: example.org');
    for (const link of shown) expect(link.getAttribute('aria-label')!.length).toBeLessThan(90);
  });
});

describe('a page that cannot be drawn', () => {
  it('says so, and tries again when asked', async () => {
    const doc = fakeDoc();
    doc.render.mockRejectedValueOnce(new Error('bad stream'));
    render(page(doc));
    await screen.findByText('This page could not be shown.');

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByText('This page could not be shown.')).toBeNull());
    expect(doc.render).toHaveBeenCalledTimes(2);
  });
});
