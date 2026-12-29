// AcroForm fields. XFA is not supported: its values are dropped where a plain form is beside it.
import {
  defaultDropdownAppearanceProvider,
  defaultOptionListAppearanceProvider,
  defaultTextFieldAppearanceProvider,
  PDFArray,
  PDFBool,
  PDFCheckBox,
  PDFDict,
  PDFDocument,
  PDFDropdown,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFOptionList,
  PDFRadioGroup,
  PDFRawStream,
  PDFRef,
  PDFStream,
  PDFString,
  PDFTextField,
  clip,
  concatTransformationMatrix,
  drawObject,
  endPath,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  StandardFonts,
  type PDFField,
  type PDFFont,
  type PDFObject,
  type PDFOperator,
  type PDFPage,
  type PDFWidgetAnnotation,
} from '@cantoo/pdf-lib';
import type { Draw } from '../../../convert/lineRender';
import { textDirection } from '../../../convert/shared';
import { displayedRect, isSideways, normalizeRotation, type Matrix } from './geometry';
import { breathe } from './queue';
import { PdfError, type FormField } from './types';
import { geometry, isolate, load, loadDrawer, save } from './writer';

const name = PDFName.of;

type Choice = PDFDropdown | PDFOptionList;
type TextLike = PDFTextField | Choice;
type Value = string | boolean | string[];
type Option = NonNullable<FormField['options']>[number];

const isChoice = (field: PDFField): field is Choice =>
  field instanceof PDFDropdown || field instanceof PDFOptionList;
const isTextLike = (field: PDFField): field is TextLike =>
  field instanceof PDFTextField || isChoice(field);

function kindOf(field: PDFField): FormField['kind'] | undefined {
  if (field instanceof PDFTextField) return 'text';
  if (field instanceof PDFCheckBox) return 'checkbox';
  if (field instanceof PDFRadioGroup) return 'radio';
  if (isChoice(field)) return 'choice';
}

/** What a list offers: the value that is stored, and what is shown for it. */
function choices(field: Choice): Option[] {
  return field.acroField.getOptions().map(({ value, display }) => ({
    value: value.decodeText(),
    label: (display ?? value).decodeText(),
  }));
}

/** The values chosen. Some writers store what is shown, which is taken back to its value. */
function chosen(field: Choice, options: Option[]): string[] {
  return field.acroField.getValues().map((stored) => {
    const value = stored.decodeText();
    if (options.some((option) => option.value === value)) return value;
    return options.find((option) => option.label === value)?.value ?? value;
  });
}

const labelled = (values: string[], options: Option[]) =>
  values.map((value) => options.find((option) => option.value === value)?.label ?? value);

function valueOf(field: PDFField): Value {
  try {
    if (field instanceof PDFCheckBox) return field.isChecked();
    if (field instanceof PDFRadioGroup) return field.getSelected() ?? '';
    if (field instanceof PDFTextField) return field.getText() ?? '';
    const values = chosen(field as Choice, choices(field as Choice));
    return (field as Choice).isMultiselect() ? values : (values[0] ?? '');
  } catch {
    // Rich text without a plain value.
    return isChoice(field) && field.isMultiselect() ? [] : '';
  }
}

/** A field entry as a viewer finds it: on the field, on one above it, or on the form. */
function inherited(dict: PDFDict, key: string, form: PDFDict): PDFObject | undefined {
  let node: unknown = dict;
  for (let depth = 0; node instanceof PDFDict && depth < 32; depth++) {
    const value = node.get(name(key));
    if (value) return value;
    node = node.lookup(name('Parent'));
  }
  return form.get(name(key));
}

function openForm(doc: PDFDocument) {
  const acro = doc.catalog.getAcroForm();
  if (!acro) return { fields: [] as PDFField[], xfa: false };
  const xfa = acro.dict.has(name('XFA'));
  const listed = acro.dict.lookup(name('Fields'));
  // Nothing but XFA: pdf-lib would take that away just by looking at the form.
  if (xfa && !(listed instanceof PDFArray && listed.size())) {
    return { fields: [] as PDFField[], xfa };
  }
  const stale = acro.dict.lookup(name('NeedAppearances')) === PDFBool.True;
  const fields = doc.getForm().getFields();
  // pdf-lib looks no higher than the field for its font, colour and alignment.
  for (const { acroField } of fields) {
    for (const key of ['DA', 'Q']) {
      const value = inherited(acroField.dict, key, acro.dict);
      if (value) acroField.dict.set(name(key), value);
    }
  }
  return { acro, stale, fields, xfa };
}

export async function readForm(pdf: Blob): Promise<FormField[]> {
  const doc = await load(pdf);
  const { fields, xfa } = openForm(doc);
  if (xfa && !fields.length) throw new PdfError('xfa');
  const pages = doc.getPages();
  // A page used twice shows the same widgets twice.
  const pagesOf = new Map<PDFDict, Set<number>>();
  pages.forEach((page, i) => {
    for (const ref of page.node.Annots()?.asArray() ?? []) {
      const dict = doc.context.lookup(ref);
      if (!(dict instanceof PDFDict)) continue;
      pagesOf.set(dict, (pagesOf.get(dict) ?? new Set()).add(i));
    }
  });

  return fields.flatMap((field): FormField[] => {
    const kind = kindOf(field);
    if (!kind) return [];
    const options = isChoice(field)
      ? choices(field)
      : field instanceof PDFRadioGroup
        ? field.getOptions().map((value) => ({ value, label: value }))
        : undefined;
    const all = field.acroField.getWidgets();
    const widgets = all.flatMap((widget, i) => {
      const option = kind === 'radio' && options?.length === all.length ? options[i].value : null;
      return [...(pagesOf.get(widget.dict) ?? [])].map((page) => ({
        page,
        rect: displayedRect(geometry(pages[page]), widget.getRectangle()),
        ...(option !== null && { option }),
      }));
    });
    if (!widgets.length) return [];
    // Flags 2 and 32: Hidden and NoView.
    const hidden = all.every((widget) => widget.hasFlag(2) || widget.hasFlag(32));
    const text = field instanceof PDFTextField ? field : undefined;
    const multiple = isChoice(field) && field.isMultiselect();
    const maxLength = text?.getMaxLength();
    // What the file itself calls the field for whoever reads it: its tooltip.
    const tip = field.acroField.dict.lookup(name('TU'));
    const label =
      tip instanceof PDFString || tip instanceof PDFHexString ? tip.decodeText().trim() : '';
    return [
      {
        name: field.getName(),
        ...(label && { label }),
        kind,
        value: valueOf(field),
        options,
        page: widgets[0].page,
        rect: widgets[0].rect,
        widgets,
        readOnly: field.isReadOnly(),
        ...(hidden && { hidden }),
        ...(text && { multiline: text.isMultiline() }),
        ...(multiple && { multiple }),
        ...(maxLength !== undefined && { maxLength }),
      },
    ];
  });
}

function choose(doc: PDFDocument, field: Choice, value: Value) {
  const multiple = field.isMultiselect();
  if (multiple ? !Array.isArray(value) : typeof value !== 'string') throw new PdfError('invalid');
  const options = choices(field);
  const offered = (value: string) => options.some((option) => option.value === value);
  // An empty value clears, unless it is one of the choices.
  const values = [value].flat().filter((one) => one !== '' || offered(one)) as string[];
  const free = field instanceof PDFDropdown && field.isEditable();
  if (!values.every((one) => typeof one === 'string' && (free || offered(one)))) {
    throw new PdfError('invalid');
  }
  const { dict } = field.acroField;
  const stored = values.map((one) => PDFHexString.fromText(one));
  if (!stored.length) dict.delete(name('V'));
  else dict.set(name('V'), stored.length === 1 ? stored[0] : doc.context.obj(stored));
  if (multiple && stored.length) {
    const indices = options.flatMap((option, i) => (values.includes(option.value) ? [i] : []));
    dict.set(name('I'), doc.context.obj(indices));
  } else {
    dict.delete(name('I'));
  }
}

/** Checks the value against the field and stores it; appearances are made afterwards. */
function setValue(doc: PDFDocument, field: PDFField, value: Value) {
  const invalid = new PdfError('invalid');
  if (field.isReadOnly()) throw invalid;
  if (field instanceof PDFCheckBox) {
    if (typeof value !== 'boolean') throw invalid;
    if (value) field.check();
    else field.uncheck();
  } else if (isChoice(field)) {
    choose(doc, field, value);
  } else if (typeof value !== 'string') {
    throw invalid;
  } else if (field instanceof PDFRadioGroup) {
    if (!value) field.clear();
    else if (field.getOptions().includes(value)) field.select(value);
    else throw invalid;
  } else if (field instanceof PDFTextField) {
    const max = field.getMaxLength();
    if (max !== undefined && value.length > max) {
      const which = `"${field.getName()}" takes at most ${max} characters`;
      throw new PdfError('invalid', which);
    }
    field.setText(value || undefined);
  } else {
    throw invalid;
  }
}

/**
 * pdf-lib's own appearance, showing what a viewer would: labels for a list's values, and
 * dots for a password.
 */
function updateAppearances(field: TextLike, font: PDFFont) {
  const view = (property: string, value: unknown) =>
    Object.create(field, { [property]: { value: () => value } });
  if (field instanceof PDFTextField) {
    if (!field.isPassword()) return field.defaultUpdateAppearances(font);
    const shown = view('getText', '\u2022'.repeat([...(field.getText() ?? '')].length));
    field.updateAppearances(font, (_, widget) =>
      defaultTextFieldAppearanceProvider(shown, widget, font),
    );
    return;
  }
  const options = choices(field);
  const shown = view('getSelected', labelled(chosen(field, options), options));
  if (field instanceof PDFDropdown) {
    field.updateAppearances(font, (_, widget) =>
      defaultDropdownAppearanceProvider(shown, widget, font),
    );
  } else {
    field.updateAppearances(font, (_, widget) =>
      defaultOptionListAppearanceProvider(shown, widget, font),
    );
  }
}

/** What a text field or list shows, and all the text that drawing it takes. */
function shownText(field: TextLike) {
  if (field instanceof PDFTextField) {
    // Dots stand for a password, whatever it holds.
    const text = field.isPassword() ? '' : String(valueOf(field));
    return { value: text, all: text, multiline: field.isMultiline() };
  }
  const options = choices(field);
  const value = labelled(chosen(field, options), options).join('\n');
  const list = field instanceof PDFOptionList;
  // A list box shows all its options.
  const all = list ? options.map((option) => option.label).join('') + value : value;
  return { value, all, multiline: list };
}

/** The fill colour a `/DA` string sets, as `#rrggbb`. */
function colourOf(appearance = '') {
  const [, list = '0', kind] =
    [...appearance.matchAll(/((?:[\d.]+\s+){1,4})(rg|g|k)\b/g)].at(-1) ?? [];
  const n = list.trim().split(/\s+/).map(Number);
  const parts =
    kind === 'rg' ? n : kind === 'k' ? [0, 1, 2].map((i) => 1 - (n[i] + n[3])) : [n[0], n[0], n[0]];
  const hex = (part: number) =>
    Math.round(Math.min(1, Math.max(0, part || 0)) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${parts.map(hex).join('')}`;
}

/** Rotation of the widget's own content, as `/MK /R` asks. */
const turns: Record<number, Matrix> = {
  0: [1, 0, 0, 1, 0, 0],
  90: [0, 1, -1, 0, 0, 0],
  180: [-1, 0, 0, -1, 0, 0],
  270: [0, -1, 1, 0, 0, 0],
};

/** The standard fonts hold Latin only, so other text is shown as the browser draws it. */
async function drawnAppearance(
  doc: PDFDocument,
  widget: PDFWidgetAnnotation,
  field: TextLike,
  draw: Draw,
  value: string,
  multiline: boolean,
) {
  const { width, height } = widget.getRectangle();
  const rotation = normalizeRotation(widget.getAppearanceCharacteristics()?.getRotation() ?? 0);
  const [w, h] = isSideways(rotation) ? [height, width] : [width, height];
  const appearance = widget.getDefaultAppearance() ?? field.acroField.getDefaultAppearance();
  const set = Number(/([\d.]+)\s+Tf/.exec(appearance ?? '')?.[1]);
  const size = set > 0 ? set : Math.min(12, Math.max(4, multiline ? 12 : h * 0.66));
  // Only a multiline field wraps.
  const color = colourOf(appearance);
  const lines = draw({ text: value, width: multiline ? w - 4 : 1e5, size, color });
  // 0 left, 1 centred, 2 right. Unsaid, the text's own direction decides.
  const { dict } = field.acroField;
  const q = dict.lookup(name('Q'));
  const align = q instanceof PDFNumber ? q.asNumber() : textDirection(value) === 'rtl' ? 2 : 0;
  const images: Record<string, PDFRef> = {};
  const operators: PDFOperator[] = [pushGraphicsState(), rectangle(0, 0, w, h), clip(), endPath()];
  let top = multiline ? h - 2 : (h + (lines[0]?.height ?? 0)) / 2;
  for (const [i, line] of lines.entries()) {
    const image = await doc.embedPng(line.image);
    images[`Line${i}`] = image.ref;
    top -= line.height;
    const x = align === 1 ? (w - line.width) / 2 : align === 2 ? w - 2 - line.width : 2;
    operators.push(
      pushGraphicsState(),
      concatTransformationMatrix(line.width, 0, 0, line.height, x, top),
      drawObject(`Line${i}`),
      popGraphicsState(),
    );
  }
  operators.push(popGraphicsState());
  const form = doc.context.formXObject(operators, {
    BBox: [0, 0, w, h],
    Matrix: turns[rotation],
    Resources: { XObject: images },
  });
  widget.setNormalAppearance(doc.context.register(form));
}

const isWidget = (dict: unknown): dict is PDFDict =>
  dict instanceof PDFDict && dict.lookup(name('Subtype')) === name('Widget');

/**
 * Draws every widget's appearance into its page, then removes the form. Returns the pages
 * drawn on, which are isolated.
 */
async function flatten(doc: PDFDocument, signal?: AbortSignal) {
  const pages = doc.getPages().filter((page) =>
    page.node
      .Annots()
      ?.asArray()
      .some((ref) => isWidget(doc.context.lookup(ref))),
  );
  await isolate(doc, pages, signal);
  // Deleted at the end: a page used twice shows the same widgets.
  const drawn = new Set<PDFRef>();
  for (const page of pages) flattenPage(doc, page, drawn);
  drawn.forEach((ref) => doc.context.delete(ref));
  doc.catalog.delete(name('AcroForm'));
  return new Set(pages);
}

function flattenPage(doc: PDFDocument, page: PDFPage, drawn: Set<PDFRef>) {
  const kept = page.node
    .Annots()!
    .asArray()
    .filter((ref) => {
      const widget = doc.context.lookup(ref);
      if (!isWidget(widget)) return true;
      const flags = widget.lookup(name('F'));
      // Hidden and NoView widgets show nothing.
      if (flags instanceof PDFNumber && flags.asNumber() & (2 | 32)) return false;
      const appearances = widget.lookup(name('AP'));
      if (!(appearances instanceof PDFDict)) return false;
      let normal = appearances.get(name('N'));
      const states = doc.context.lookup(normal);
      // A button has one appearance per state.
      if (states instanceof PDFDict && !(states instanceof PDFStream)) {
        const state = widget.lookup(name('AS'));
        normal = states.get(state instanceof PDFName ? state : name('Off'));
      }
      if (normal instanceof PDFRef) stamp(doc, page, normal, widget);
      if (ref instanceof PDFRef) drawn.add(ref);
      return false;
    });
  page.node.set(name('Annots'), doc.context.obj(kept));
}

/** Fits an appearance to the widget's rectangle as a viewer does. */
function stamp(doc: PDFDocument, page: PDFPage, ref: PDFRef, widget: PDFDict) {
  const form = doc.context.lookup(ref);
  if (!(form instanceof PDFStream || form instanceof PDFRawStream)) return;
  const numbers = (dict: PDFDict, key: string) => {
    const list = dict.lookup(name(key));
    return list instanceof PDFArray
      ? list.asArray().map((item) => Number(String(doc.context.lookup(item))))
      : undefined;
  };
  const rect = numbers(widget, 'Rect');
  const box = numbers(form.dict, 'BBox');
  if (!rect || !box) return;
  const [a, b, c, d, e, f] = numbers(form.dict, 'Matrix') ?? turns[0];
  const corners = [0, 2].flatMap((x) =>
    [1, 3].map((y) => [a * box[x] + c * box[y] + e, b * box[x] + d * box[y] + f]),
  );
  const range = (values: number[]): [number, number] => [
    Math.min(...values),
    Math.max(...values) - Math.min(...values),
  ];
  const [x, width] = range(corners.map((corner) => corner[0]));
  const [y, height] = range(corners.map((corner) => corner[1]));
  if (!width || !height) return;
  const sx = Math.abs(rect[2] - rect[0]) / width;
  const sy = Math.abs(rect[3] - rect[1]) / height;
  form.dict.set(name('Subtype'), name('Form'));
  const key = page.node.newXObject('Field', ref);
  page.pushOperators(
    pushGraphicsState(),
    concatTransformationMatrix(
      sx,
      0,
      0,
      sy,
      Math.min(rect[0], rect[2]) - x * sx,
      Math.min(rect[1], rect[3]) - y * sy,
    ),
    drawObject(key),
    popGraphicsState(),
  );
}

/**
 * Sets the values, redraws what they changed and flattens if asked. Returns the pages the
 * flattening drew on.
 */
export async function completeForm(
  doc: PDFDocument,
  values: Record<string, Value>,
  flat: boolean,
  signal?: AbortSignal,
): Promise<Set<PDFPage>> {
  const { acro, stale, fields } = openForm(doc);
  if (!acro) {
    if (Object.keys(values).length) throw new PdfError('invalid');
    return new Set();
  }
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const known = new Set(font.getCharacterSet());
  const encodable = (text: string) =>
    Array.from(text).every((c) => c === '\n' || c === '\r' || known.has(c.codePointAt(0)!));

  const byName = new Map(fields.map((field) => [field.getName(), field]));
  const changed = new Set<PDFField>();
  for (const [key, value] of Object.entries(values)) {
    const field = byName.get(key);
    if (!field) throw new PdfError('invalid');
    setValue(doc, field, value);
    changed.add(field);
  }

  let draw: Draw | undefined;
  for (const field of fields) {
    await breathe(signal);
    if (!kindOf(field)) continue;
    // Buttons keep the looks they came with; text is drawn again when it changed.
    const redraw =
      field.needsAppearancesUpdate() || (isTextLike(field) && (changed.has(field) || stale));
    if (!redraw) continue;
    try {
      if (!isTextLike(field)) {
        field.defaultUpdateAppearances(font);
        continue;
      }
      const { value, all, multiline } = shownText(field);
      if (encodable(all)) {
        updateAppearances(field, font);
        continue;
      }
      draw ??= await loadDrawer();
      for (const widget of field.acroField.getWidgets()) {
        await drawnAppearance(doc, widget, field, draw, value, multiline);
      }
    } catch (error) {
      // An untouched field with an odd definition keeps the look it has.
      if (changed.has(field)) throw error;
    }
  }
  // Viewers must show these appearances, not make their own.
  acro.dict.delete(name('NeedAppearances'));
  return flat ? flatten(doc, signal) : new Set();
}

export async function fillForm(
  pdf: Blob,
  values: Record<string, Value>,
  options: { flatten?: boolean } = {},
  signal?: AbortSignal,
): Promise<Blob> {
  const doc = await load(pdf);
  const { fields, xfa } = openForm(doc);
  if (xfa && !fields.length) throw new PdfError('xfa');
  await completeForm(doc, values, !!options.flatten, signal);
  return save(doc);
}
