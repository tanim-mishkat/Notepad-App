// AcroForm fields. XFA is not supported: its values are dropped where a plain form is beside it.
import {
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
  type PDFOperator,
  type PDFPage,
  type PDFWidgetAnnotation,
} from '@cantoo/pdf-lib';
import type { Draw } from '../../../convert/lineRender';
import { textDirection } from '../../../convert/shared';
import { displayedRect, isSideways, normalizeRotation, type Matrix } from './geometry';
import { breathe } from './queue';
import { PdfError, type FormField } from './types';
import { geometry, load, loadDrawer, ownContents, save } from './writer';

const name = PDFName.of;

type TextLike = PDFTextField | PDFDropdown | PDFOptionList;
const isTextLike = (field: PDFField): field is TextLike =>
  field instanceof PDFTextField || field instanceof PDFDropdown || field instanceof PDFOptionList;

function kindOf(field: PDFField): FormField['kind'] | undefined {
  if (field instanceof PDFTextField) return 'text';
  if (field instanceof PDFCheckBox) return 'checkbox';
  if (field instanceof PDFRadioGroup) return 'radio';
  if (field instanceof PDFDropdown || field instanceof PDFOptionList) return 'choice';
}

function valueOf(field: PDFField): string | boolean {
  try {
    if (field instanceof PDFCheckBox) return field.isChecked();
    if (field instanceof PDFRadioGroup) return field.getSelected() ?? '';
    if (field instanceof PDFTextField) return field.getText() ?? '';
    return (field as PDFDropdown).getSelected()[0] ?? '';
  } catch {
    // Rich text without a plain value.
    return '';
  }
}

async function openForm(pdf: Blob) {
  const doc = await load(pdf);
  const acro = doc.catalog.getAcroForm();
  if (!acro) return { doc, fields: [] as PDFField[] };
  const xfa = acro.dict.has(name('XFA'));
  const stale = acro.dict.lookup(name('NeedAppearances')) === PDFBool.True;
  const fields = doc.getForm().getFields();
  if (xfa && !fields.length) throw new PdfError('xfa');
  return { doc, acro, stale, fields };
}

export async function readForm(pdf: Blob): Promise<FormField[]> {
  const { doc, fields } = await openForm(pdf);
  const pages = doc.getPages();
  const pageOf = new Map<PDFDict, number>();
  pages.forEach((page, i) => {
    for (const ref of page.node.Annots()?.asArray() ?? []) {
      const dict = doc.context.lookup(ref);
      if (dict instanceof PDFDict) pageOf.set(dict, i);
    }
  });

  return fields.flatMap((field): FormField[] => {
    const kind = kindOf(field);
    if (!kind) return [];
    const options =
      field instanceof PDFRadioGroup ||
      field instanceof PDFDropdown ||
      field instanceof PDFOptionList
        ? field.getOptions()
        : undefined;
    const all = field.acroField.getWidgets();
    const widgets = all.flatMap((widget, i) => {
      const page = pageOf.get(widget.dict);
      if (page === undefined) return [];
      const rect = displayedRect(geometry(pages[page]), widget.getRectangle());
      const option = kind === 'radio' && options?.length === all.length ? options[i] : undefined;
      return [{ page, rect, ...(option !== undefined && { option }) }];
    });
    if (!widgets.length) return [];
    return [
      {
        name: field.getName(),
        kind,
        value: valueOf(field),
        options,
        page: widgets[0].page,
        rect: widgets[0].rect,
        widgets,
        readOnly: field.isReadOnly(),
        multiline: field instanceof PDFTextField ? field.isMultiline() : undefined,
      },
    ];
  });
}

/** Checks the value against the field and stores it; appearances are made afterwards. */
function setValue(field: PDFField, value: string | boolean, encodable: (text: string) => boolean) {
  const invalid = new PdfError('invalid');
  if (field.isReadOnly()) throw invalid;
  if (field instanceof PDFCheckBox) {
    if (typeof value !== 'boolean') throw invalid;
    if (value) field.check();
    else field.uncheck();
    return;
  }
  if (typeof value !== 'string') throw invalid;
  if (field instanceof PDFRadioGroup) {
    if (!value) field.clear();
    else if (field.getOptions().includes(value)) field.select(value);
    else throw invalid;
  } else if (field instanceof PDFTextField) {
    const max = field.getMaxLength();
    if (max !== undefined && value.length > max) throw invalid;
    field.setText(value || undefined);
  } else if (field instanceof PDFDropdown || field instanceof PDFOptionList) {
    const listed = field.getOptions().includes(value);
    const free = field instanceof PDFDropdown && field.isEditable();
    if (value && !listed && !free) throw invalid;
    if (!value) field.clear();
    else if (encodable(value)) field.select(value);
    else {
      // `select` would draw it with the standard font, which cannot.
      field.acroField.dict.set(name('V'), PDFHexString.fromText(value));
      field.acroField.dict.delete(name('I'));
    }
  } else {
    throw invalid;
  }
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
  draw: Draw,
  value: string,
  multiline: boolean,
) {
  const { width, height } = widget.getRectangle();
  const rotation = normalizeRotation(widget.getAppearanceCharacteristics()?.getRotation() ?? 0);
  const [w, h] = isSideways(rotation) ? [height, width] : [width, height];
  const set = Number(/([\d.]+)\s+Tf/.exec(widget.getDefaultAppearance() ?? '')?.[1]);
  const size = set > 0 ? set : Math.min(12, Math.max(4, multiline ? 12 : h * 0.66));
  // Only a multiline field wraps.
  const lines = draw({ text: value, width: multiline ? w - 4 : 1e5, size, color: '#000000' });
  const rtl = textDirection(value) === 'rtl';
  const images: Record<string, PDFRef> = {};
  const operators: PDFOperator[] = [pushGraphicsState(), rectangle(0, 0, w, h), clip(), endPath()];
  let top = multiline ? h - 2 : (h + (lines[0]?.height ?? 0)) / 2;
  for (const [i, line] of lines.entries()) {
    const image = await doc.embedPng(line.image);
    images[`Line${i}`] = image.ref;
    top -= line.height;
    const x = rtl ? w - 2 - line.width : 2;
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

/** Draws every widget's appearance into its page, then removes the form. */
function flatten(doc: PDFDocument) {
  for (const page of doc.getPages()) flattenPage(doc, page);
  doc.catalog.delete(name('AcroForm'));
}

function flattenPage(doc: PDFDocument, page: PDFPage) {
  const annots = page.node.Annots();
  if (!annots) return;
  const kept = annots.asArray().filter((ref) => {
    const widget = doc.context.lookup(ref);
    if (!(widget instanceof PDFDict) || widget.lookup(name('Subtype')) !== name('Widget')) {
      return true;
    }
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
    if (ref instanceof PDFRef) doc.context.delete(ref);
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
  ownContents(page.node);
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

export async function fillForm(
  pdf: Blob,
  values: Record<string, string | boolean>,
  options: { flatten?: boolean } = {},
  signal?: AbortSignal,
): Promise<Blob> {
  const { doc, acro, stale, fields } = await openForm(pdf);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const known = new Set(font.getCharacterSet());
  const encodable = (text: string) =>
    Array.from(text).every((c) => c === '\n' || c === '\r' || known.has(c.codePointAt(0)!));

  const byName = new Map(fields.map((field) => [field.getName(), field]));
  const changed = new Set<PDFField>();
  for (const [key, value] of Object.entries(values)) {
    const field = byName.get(key);
    if (!field) throw new PdfError('invalid');
    setValue(field, value, encodable);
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
    const value = isTextLike(field) ? String(valueOf(field)) : '';
    // A list box shows all its options.
    const shown = field instanceof PDFOptionList ? field.getOptions().join('') + value : value;
    if (isTextLike(field) && !encodable(shown)) {
      draw ??= await loadDrawer();
      const multiline = field instanceof PDFTextField && field.isMultiline();
      for (const widget of field.acroField.getWidgets()) {
        await drawnAppearance(doc, widget, draw, value, multiline);
      }
      continue;
    }
    try {
      field.defaultUpdateAppearances(font);
    } catch (error) {
      // An untouched field with an odd definition keeps the look it has.
      if (changed.has(field)) throw error;
    }
  }
  // Viewers must show these appearances, not make their own.
  acro?.dict.delete(name('NeedAppearances'));
  if (options.flatten && acro) flatten(doc);
  return save(doc);
}
