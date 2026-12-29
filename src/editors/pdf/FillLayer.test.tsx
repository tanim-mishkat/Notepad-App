import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Engine from './engine';
import { PdfError, type FormField } from './engine';
import FillLayer from './FillLayer';
import { FillContext, useFill } from './useFill';

const engine = vi.hoisted(() => ({ readForm: vi.fn() }));
vi.mock('./engine', async (original) => ({ ...(await original<typeof Engine>()), ...engine }));

const at = (page: number, y: number, x = 20) => ({ page, rect: { x, y, width: 160, height: 20 } });
const field = (name: string, more: Partial<FormField> = {}): FormField => ({
  name,
  kind: 'text',
  value: '',
  readOnly: false,
  ...at(0, 100),
  widgets: [at(0, 100)],
  ...more,
});

const FORM: FormField[] = [
  field('name', { label: 'Full name', value: 'Ada' }),
  field('code', { maxLength: 4, ...at(0, 130), widgets: [at(0, 130)] }),
  field('ref', { value: 'R-1', readOnly: true }),
  field('secret', { hidden: true, value: 'x' }),
  field('via', {
    kind: 'radio',
    label: 'Contact by',
    value: 'mail',
    options: [
      { value: 'mail', label: 'Email' },
      { value: 'tel', label: 'Phone' },
    ],
    widgets: [
      { ...at(0, 200), option: 'mail' },
      { ...at(0, 200, 200), option: 'tel' },
    ],
  }),
  field('country', {
    kind: 'choice',
    value: 'ca',
    options: [
      { value: 'ca', label: 'Canada' },
      { value: 'bd', label: 'Bangladesh' },
    ],
  }),
  field('langs', {
    kind: 'choice',
    multiple: true,
    value: ['en'],
    options: [
      { value: 'bn', label: 'Bengali' },
      { value: 'en', label: 'English' },
      { value: 'fr', label: 'French' },
    ],
  }),
  field('notes', { multiline: true }),
  field('agree', { kind: 'checkbox', value: false, label: 'I agree' }),
  field('far', { ...at(3, 40), widgets: [at(3, 40)] }),
];

const goTo = vi.fn();
const onRefused = vi.fn();
const onChange = vi.fn();
let fill: ReturnType<typeof useFill>;

interface HostProps {
  has?: boolean;
  live?: boolean;
  busy?: boolean;
  page?: number;
  view?: number;
  initial?: Record<string, string | boolean | string[]>;
}

const BLOB = new Blob(['form']);

function Host({ has = true, live = true, busy = false, page = 0, view = 1, initial }: HostProps) {
  const now = useFill({ blob: BLOB, has, initial, busy, goTo, onRefused, onChange });
  // For the tests to ask, as the bar does.
  useEffect(() => {
    fill = now;
  });
  return (
    <FillContext value={{ ...now.fill, live }}>
      <FillLayer page={page} size={{ width: 612, height: 792 }} view={view} />
    </FillContext>
  );
}

async function shown(props: HostProps = {}, form: FormField[] = FORM) {
  engine.readForm.mockResolvedValue(form);
  const view = render(<Host {...props} />);
  await waitFor(() => expect(fill.form).toBe(form));
  return view;
}

const controls = () => [...document.querySelectorAll<HTMLInputElement>('[data-field]')];
const named = (name: string) => controls().filter((one) => one.dataset.field === name);
const one = (name: string) => named(name)[0]!;
const focus = (on: HTMLElement) => act(() => on.focus());
const key = (on: Element, key: string, more = {}) =>
  fireEvent.keyDown(on, { key, cancelable: true, ...more });

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe('the fields of a page', () => {
  it('are real controls of their kind, in the form’s order, without the hidden one', async () => {
    await shown();
    expect(controls().map((c) => [c.dataset.field, c.tagName, c.type])).toEqual([
      ['name', 'INPUT', 'text'],
      ['code', 'INPUT', 'text'],
      ['ref', 'INPUT', 'text'],
      ['via', 'INPUT', 'radio'],
      ['via', 'INPUT', 'radio'],
      ['country', 'SELECT', 'select-one'],
      ['langs', 'SELECT', 'select-multiple'],
      ['notes', 'TEXTAREA', 'textarea'],
      ['agree', 'INPUT', 'checkbox'],
    ]);
    // Only what is on this page is laid over it.
    expect(named('far')).toEqual([]);
    expect(named('secret')).toEqual([]);
  });

  it('are named for a reader by what the file calls them, or else by their name', async () => {
    await shown();
    expect(screen.getByLabelText('Full name')).toBe(one('name'));
    expect(screen.getByLabelText('code')).toBe(one('code'));
    expect(screen.getByLabelText('I agree')).toBe(one('agree'));
    // Each button of a group says which answer it is.
    expect(named('via').map((c) => c.getAttribute('aria-label'))).toEqual([
      'Contact by: Email',
      'Contact by: Phone',
    ]);
    expect(new Set(named('via').map((c) => c.name)).size).toBe(1);
  });

  it('show what the file holds, and take no more letters than the field does', async () => {
    await shown();
    expect(one('name').value).toBe('Ada');
    expect(one('code').maxLength).toBe(4);
    expect(named('via').map((c) => c.checked)).toEqual([true, false]);
    expect(one('country').value).toBe('ca');
    const langs = one('langs') as unknown as HTMLSelectElement;
    expect([...langs.selectedOptions].map((o) => o.value)).toEqual(['en']);
    expect(one('agree').checked).toBe(false);
  });

  it('sit where the file puts them, whatever the zoom', async () => {
    await shown({ view: 2 });
    const { left, top, width, height, transform } = one('code').style;
    // Laid out four times over and scaled back: 160 x 20 points at twice the size.
    expect([left, top, width, height, transform]).toEqual([
      '40px',
      '260px',
      '640px',
      '80px',
      'scale(0.5)',
    ]);
  });

  it('cannot be changed where the file locks them, or while they are only shown', async () => {
    const view = await shown();
    expect(one('ref').disabled).toBe(true);
    expect(one('ref').dataset.locked).toBe('true');
    expect(one('name').disabled).toBe(false);
    expect(one('name').dataset.locked).toBeUndefined();

    view.rerender(<Host live={false} />);
    expect(controls().every((c) => c.disabled)).toBe(true);
  });
});

describe('answering', () => {
  it('keeps each kind of answer, and only those that differ from the file', async () => {
    await shown();
    fireEvent.change(one('name'), { target: { value: 'Grace' } });
    fireEvent.click(named('via')[1]!);
    fireEvent.change(one('country'), { target: { value: 'bd' } });
    fireEvent.click(one('agree'));
    fireEvent.change(one('notes'), { target: { value: 'one\ntwo' } });
    expect(fill.values).toEqual({
      name: 'Grace',
      via: 'tel',
      country: 'bd',
      agree: true,
      notes: 'one\ntwo',
    });
    expect(fill.changed).toBe(true);
    expect(named('via').map((c) => c.checked)).toEqual([false, true]);
    expect(onChange).toHaveBeenCalledTimes(5);

    // Put back as the file has it: no answer of its own any more.
    fireEvent.change(one('name'), { target: { value: 'Ada' } });
    fireEvent.click(one('agree'));
    expect(fill.values).toEqual({ via: 'tel', country: 'bd', notes: 'one\ntwo' });
  });

  it('takes every chosen line of a list that allows several', async () => {
    await shown();
    const langs = one('langs') as unknown as HTMLSelectElement;
    for (const option of langs.options) option.selected = option.value !== 'en';
    fireEvent.change(langs);
    expect(fill.values).toEqual({ langs: ['bn', 'fr'] });

    // The same lines as the file has, in whatever order, are no change.
    for (const option of langs.options) option.selected = option.value === 'en';
    fireEvent.change(langs);
    expect(fill.values).toEqual({});
    expect(fill.changed).toBe(false);
  });

  it('cuts what is typed to what the field holds', async () => {
    await shown();
    fireEvent.change(one('code'), { target: { value: 'ABCDEFG' } });
    expect(fill.values).toEqual({ code: 'ABCD' });
  });

  it('changes nothing under a write', async () => {
    await shown({ busy: true });
    fireEvent.change(one('name'), { target: { value: 'Grace' } });
    expect(fill.values).toEqual({});
    expect(onChange).not.toHaveBeenCalled();
  });

  it('brings back the answers that still fit the form, and lets the rest go', async () => {
    await shown({ initial: { name: 'Grace', gone: 'x', agree: 'yes', ref: 'R-2' } });
    expect(fill.values).toEqual({ name: 'Grace' });
    expect(one('name').value).toBe('Grace');
  });

  it('lets them all go when asked', async () => {
    await shown();
    fireEvent.click(one('agree'));
    act(() => fill.reset());
    expect(fill.values).toEqual({});
    expect(one('agree').checked).toBe(false);
  });
});

describe('moving between fields', () => {
  it('goes the form’s way with Tab and Enter, past what is locked or hidden', async () => {
    await shown();
    focus(one('name'));
    expect(fill.current).toBe('name');
    expect(key(one('name'), 'Enter')).toBe(false);
    expect(document.activeElement).toBe(one('code'));
    // `ref` is locked and `secret` hidden: the group is next, at its answer.
    expect(key(one('code'), 'Tab')).toBe(false);
    expect(document.activeElement).toBe(named('via')[0]);
    key(named('via')[0]!, 'Tab');
    expect(document.activeElement).toBe(one('country'));

    key(one('country'), 'Tab', { shiftKey: true });
    expect(document.activeElement).toBe(named('via')[0]);
    key(named('via')[0]!, 'Tab', { shiftKey: true });
    expect(document.activeElement).toBe(one('code'));
  });

  it('leaves Enter to a field of several lines, and the ends of the form to the browser', async () => {
    await shown();
    focus(one('notes'));
    expect(key(one('notes'), 'Enter')).toBe(true);
    expect(document.activeElement).toBe(one('notes'));
    // Before the first there is none: Shift+Tab goes on as it would.
    expect(key(one('name'), 'Tab', { shiftKey: true })).toBe(true);
  });

  it('counts where it is among the fields that can be answered', async () => {
    await shown();
    expect([fill.count, fill.at]).toEqual([8, -1]);
    focus(one('code'));
    expect(fill.at).toBe(1);
    focus(one('agree'));
    expect(fill.at).toBe(6);
  });

  it('asks for the page of a field that is not drawn, and focuses it once it is', async () => {
    const view = await shown();
    focus(one('agree'));
    key(one('agree'), 'Tab');
    expect(goTo).toHaveBeenCalledWith(3);
    expect(document.activeElement).toBe(one('agree'));

    view.rerender(<Host page={3} />);
    await waitFor(() => expect(document.activeElement).toBe(one('far')));
    // Arrived: it is not gone to again.
    goTo.mockClear();
    view.rerender(<Host page={3} view={2} />);
    expect(goTo).not.toHaveBeenCalled();
  });

  it('starts at the first from nowhere, and at the last going back', async () => {
    await shown();
    act(() => void fill.go(undefined, 1));
    expect(document.activeElement).toBe(one('name'));
    act(() => void fill.go(undefined, -1));
    expect(goTo).toHaveBeenCalledWith(3);
  });
});

describe('reading the form', () => {
  it('is not asked of a file without one', async () => {
    render(<Host has={false} />);
    await act(async () => {});
    expect(engine.readForm).not.toHaveBeenCalled();
    expect(fill.form).toBeUndefined();
  });

  it('is asked once, of the file itself', async () => {
    const view = await shown();
    view.rerender(<Host view={2} />);
    expect(engine.readForm).toHaveBeenCalledTimes(1);
    expect(engine.readForm).toHaveBeenCalledWith(BLOB);
  });

  it('says so of a form that cannot be filled in here, without calling the file refused', async () => {
    engine.readForm.mockRejectedValue(new PdfError('xfa'));
    render(<Host />);
    await waitFor(() => expect(fill.form).toBe('xfa'));
    expect([fill.count, controls().length]).toEqual([0, 0]);
    expect(onRefused).not.toHaveBeenCalled();
  });

  it('has no fields for a file that could not be read, and hands on why', async () => {
    const error = new PdfError('damaged');
    engine.readForm.mockRejectedValue(error);
    render(<Host />);
    await waitFor(() => expect(onRefused).toHaveBeenCalledWith(error));
    expect(fill.form).toEqual([]);
    expect(fill.count).toBe(0);
  });
});
