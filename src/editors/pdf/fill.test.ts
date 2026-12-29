import { describe, expect, it } from 'vitest';
import type { FormField } from './engine';
import {
  answered,
  asButtons,
  canFill,
  controlsOn,
  fitting,
  labelOf,
  letterSize,
  neighbour,
  optionLabel,
  valueOf,
} from './fill';

const at = (page: number, y: number) => ({ page, rect: { x: 20, y, width: 160, height: 20 } });
const field = (name: string, more: Partial<FormField> = {}): FormField => ({
  name,
  kind: 'text',
  value: '',
  readOnly: false,
  ...at(0, 100),
  widgets: [at(0, 100)],
  ...more,
});

const fields: FormField[] = [
  field('name', { value: 'Ada', maxLength: 5 }),
  field('agree', { kind: 'checkbox', value: false }),
  field('secret', { hidden: true }),
  field('colour', {
    kind: 'radio',
    value: 'red',
    options: [
      { value: 'red', label: 'Red' },
      { value: 'blue', label: 'Blue' },
    ],
    widgets: [
      { ...at(0, 200), option: 'red' },
      { ...at(1, 50), option: 'blue' },
    ],
  }),
  field('locked', { value: 'fixed', readOnly: true }),
  field('langs', {
    kind: 'choice',
    value: ['en'],
    multiple: true,
    options: ['en', 'de', 'fr'].map((value) => ({ value, label: value.toUpperCase() })),
    ...at(1, 300),
    widgets: [at(1, 300)],
  }),
];

describe('answers', () => {
  it("are the file's own until one is given", () => {
    expect(valueOf(fields[0]!, {})).toBe('Ada');
    expect(valueOf(fields[0]!, { name: '' })).toBe('');
    expect(valueOf(fields[1]!, { agree: true })).toBe(true);
  });

  it('hold only what differs from the file', () => {
    const one = answered(fields, {}, 'name', 'Bob');
    expect(one).toEqual({ name: 'Bob' });
    const two = answered(fields, one, 'agree', true);
    expect(two).toEqual({ name: 'Bob', agree: true });
    // Put back as the file has it, an answer is no change any more.
    expect(answered(fields, two, 'name', 'Ada')).toEqual({ agree: true });
    expect(answered(fields, two, 'agree', false)).toEqual({ name: 'Bob' });
    // The same answer again is the same answers.
    expect(answered(fields, two, 'name', 'Bob')).toBe(two);
    expect(answered(fields, {}, 'name', 'Ada')).toEqual({});
  });

  it('are cut to what a field holds', () => {
    expect(answered(fields, {}, 'name', 'Charlotte')).toEqual({ name: 'Charl' });
    expect(answered(fields, {}, 'langs', ['en', 'de', 'fr', 'en', 'de', 'fr'])).toEqual({
      langs: ['en', 'de', 'fr', 'en', 'de', 'fr'],
    });
  });

  it('take several choices in any order as the same', () => {
    const picked = answered(fields, {}, 'langs', ['fr', 'en']);
    expect(picked).toEqual({ langs: ['fr', 'en'] });
    expect(answered(fields, picked, 'langs', ['en', 'fr'])).toBe(picked);
    expect(answered(fields, picked, 'langs', ['en'])).toEqual({});
    expect(answered(fields, picked, 'langs', [])).toEqual({ langs: [] });
  });

  it('are not taken for a field that is locked, hidden or not there', () => {
    const values = {};
    expect(answered(fields, values, 'locked', 'x')).toBe(values);
    expect(answered(fields, values, 'secret', 'x')).toBe(values);
    expect(answered(fields, values, 'nobody', 'x')).toBe(values);
    expect([fields[0], fields[2], fields[4]].map((one) => canFill(one!))).toEqual([
      true,
      false,
      false,
    ]);
  });

  it('that were left are kept only where they still fit the form', () => {
    const left = { name: 'Bob', agree: true, langs: ['de'] };
    expect(fitting(fields, left)).toBe(left);
    expect(
      fitting(fields, { ...left, gone: 'x', locked: 'y', agree: 'yes', langs: 'de', name: ['a'] }),
    ).toEqual({});
    expect(fitting(fields, { name: 'Bob', gone: 'x' })).toEqual({ name: 'Bob' });
  });
});

describe('fields on the page', () => {
  it('are called what the file calls them for a reader, or by their name', () => {
    expect(labelOf(field('f1_01[0]', { label: 'First name' }))).toBe('First name');
    expect(labelOf(field('f1_01[0]'))).toBe('f1_01[0]');
    expect(optionLabel(fields[3]!, 'blue')).toBe('colour: Blue');
    expect(optionLabel(field('q', { label: 'Colour', kind: 'radio' }), 'other')).toBe(
      'Colour: other',
    );
  });

  it("are laid over the page each widget is on, in the form's order, without the hidden", () => {
    expect(controlsOn(fields, 0).map(({ field, n }) => [field.name, n])).toEqual([
      ['name', 0],
      ['agree', 0],
      ['colour', 0],
      ['locked', 0],
    ]);
    expect(
      controlsOn(fields, 1).map(({ field, n, widget }) => [field.name, n, widget.option]),
    ).toEqual([
      ['colour', 1, 'blue'],
      ['langs', 0, undefined],
    ]);
    expect(controlsOn(fields, 2)).toEqual([]);
  });

  it('make one list of radio buttons that cannot be told apart', () => {
    const blind = field('pick', {
      kind: 'radio',
      options: [{ value: 'a', label: 'a' }],
      widgets: [at(0, 10), at(1, 10)],
    });
    expect(asButtons(blind)).toBe(false);
    expect(asButtons(fields[3]!)).toBe(true);
    expect(asButtons(fields[0]!)).toBe(false);
    expect(controlsOn([blind], 0)).toHaveLength(1);
    // Only where the first of them is.
    expect(controlsOn([blind], 1)).toHaveLength(0);
  });

  it("are gone through in the form's order, past what cannot be answered", () => {
    const names = (from: string | undefined, by: 1 | -1) => neighbour(fields, from, by)?.name;
    expect(names(undefined, 1)).toBe('name');
    expect(names(undefined, -1)).toBe('langs');
    expect(names('name', 1)).toBe('agree');
    // Over the hidden one, and over the locked one.
    expect(names('agree', 1)).toBe('colour');
    expect(names('colour', 1)).toBe('langs');
    expect(names('langs', -1)).toBe('colour');
    expect(names('langs', 1)).toBeUndefined();
    expect(names('name', -1)).toBeUndefined();
    // From a field that takes no answer, as from nowhere.
    expect(names('locked', 1)).toBe('name');
  });

  it('are written as large as a viewer would write in them', () => {
    expect(letterSize(20)).toBeCloseTo(12);
    expect(letterSize(10)).toBeCloseTo(6.6);
    expect(letterSize(3)).toBe(4);
    expect(letterSize(100)).toBe(12);
    expect(letterSize(10, true)).toBe(12);
  });
});
