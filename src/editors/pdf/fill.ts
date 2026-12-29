// What a PDF form's fields are to the screen that fills them in. Pure.
import type { FormField, FormWidget } from './engine';

export type Value = string | boolean | string[];
/** Answers by field name: only those that differ from the file's own. */
export type Values = Record<string, Value>;

/** A field that can be answered: shown by the file, and not locked by it. */
export const canFill = (field: FormField) => !field.hidden && !field.readOnly;

const equal = (a: Value, b: Value) =>
  Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && [...a].sort().every((one, i) => one === [...b].sort()[i])
    : a === b;

export const valueOf = (field: FormField, values: Values): Value =>
  field.name in values ? values[field.name]! : field.value;

/**
 * The answers with one more. Text is cut to what the field holds; an answer that is the
 * file's own again is no change, and one to a locked field is not taken.
 */
export function answered(fields: FormField[], values: Values, name: string, value: Value): Values {
  const field = fields.find((one) => one.name === name);
  if (!field || !canFill(field)) return values;
  const wanted =
    typeof value === 'string' && field.maxLength !== undefined
      ? value.slice(0, field.maxLength)
      : value;
  if (equal(valueOf(field, values), wanted)) return values;
  const next = { ...values };
  if (equal(field.value, wanted)) delete next[name];
  else next[name] = wanted;
  return next;
}

/** Answers left for a form that still has their fields, of their kind. */
export function fitting(fields: FormField[], values: Values): Values {
  const kept = Object.entries(values).filter(([name, value]) => {
    const field = fields.find((one) => one.name === name);
    return (
      !!field &&
      canFill(field) &&
      typeof value === typeof field.value &&
      Array.isArray(value) === Array.isArray(field.value)
    );
  });
  return kept.length === Object.keys(values).length ? values : Object.fromEntries(kept);
}

/** What the file calls a field: its own words for a reader, or else its name. */
export const labelOf = (field: FormField) => field.label || field.name;

/** A radio button says which answer it is, after the question. */
export function optionLabel(field: FormField, option: string): string {
  const label = field.options?.find((one) => one.value === option)?.label ?? option;
  return `${labelOf(field)}: ${label}`;
}

/** Each button of a radio group is its own answer only where the file says which. */
export const asButtons = (field: FormField) =>
  field.kind === 'radio' && field.widgets.every((widget) => widget.option !== undefined);

export interface Control {
  field: FormField;
  widget: FormWidget;
  /** Which of the field's widgets, for telling them apart. */
  n: number;
}

/** What is laid over `page`, in the engine's order. */
export function controlsOn(fields: FormField[], page: number): Control[] {
  return fields.flatMap((field) => {
    if (field.hidden) return [];
    const all = field.widgets.map((widget, n) => ({ field, widget, n }));
    // Buttons that cannot be told apart are one list, where the first of them is.
    const used = field.kind === 'radio' && !asButtons(field) ? all.slice(0, 1) : all;
    return used.filter(({ widget }) => widget.page === page);
  });
}

/** The field to answer after `name`, or before it; from nowhere, the first or the last. */
export function neighbour(
  fields: FormField[],
  name: string | undefined,
  by: 1 | -1,
): FormField | undefined {
  const open = fields.filter(canFill);
  const at = open.findIndex((field) => field.name === name);
  return at < 0 ? open.at(by > 0 ? 0 : -1) : open[at + by];
}

/** Letters as large as a viewer would write them in a field this high, in points. */
export const letterSize = (height: number, multiline?: boolean) =>
  Math.min(12, Math.max(4, multiline ? 12 : height * 0.66));
