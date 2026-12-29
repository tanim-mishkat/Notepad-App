import { eachCell, newSheet, putCell, validMerges } from './cells';
import { dateParts, display, isDateFormat, serialOf } from './format';
import { dataStyle, writeDataStyle } from './odsFormat';
import { validFormat } from './numfmt';
import { fromOpenFormula, toOpenFormula } from './odsFormula';
import { cellName, colIndex } from './refs';
import { MAX_COLS, MAX_ROWS, SheetError } from './types';
import type { Cell, Sheet, Workbook } from './types';
import { fromFile, savedAs } from './xlsxFormula';
import { escapeXml, scanXml, type Tag } from './xml';
import { zip, type Entries } from './zip';

// OpenDocument spreadsheets. Written here rather than by SheetJS, whose writer drops error
// cells, hidden sheets and column widths and garbles dates, and whose reader skips widths,
// frozen panes and hidden sheets.

export const ODS_MIME = 'application/vnd.oasis.opendocument.spreadsheet';

const ERROR = /^(#(NULL!|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A|CIRC!)|Err:\d+)$/;
/** Pixels to a unit of length, at 96 to the inch. */
const UNITS: Record<string, number> = { in: 96, cm: 96 / 2.54, mm: 9.6 / 2.54, pt: 96 / 72, px: 1 };

const pixels = (length: string) => {
  const [, value, unit] = /^([\d.]+)(in|cm|mm|pt|px)$/.exec(length) ?? [];
  return value ? Math.round(Number(value) * UNITS[unit!]!) : undefined;
};

const decoder = new TextDecoder();

interface Styles {
  codes: Map<string, string>;
  cells: Map<string, { data?: string; parent?: string }>;
  widths: Map<string, number>;
  hidden: Set<string>;
}

/** Reads the styles of `styles.xml` or `content.xml` into `styles`. */
function styleReader(styles: Styles) {
  let data: ReturnType<typeof dataStyle> | undefined;
  let style: Record<string, string> | undefined;
  let literal: 'text' | 'currency' | undefined;
  let buffer = '';
  return {
    tag(tag: Tag) {
      const { name, attributes, closing, empty } = tag;
      if (name.startsWith('number:') && name.endsWith('-style')) {
        if (closing && data) styles.codes.set(data.name, data.code(styles.codes));
        data = closing || empty ? undefined : dataStyle(tag);
      } else if (data) {
        if (name === 'number:text' || name === 'number:currency-symbol') {
          if (closing) data.text(buffer, literal === 'currency');
          literal = closing || empty ? undefined : name === 'number:text' ? 'text' : 'currency';
          buffer = '';
        } else if (!closing) data.element(tag);
      } else if (name === 'style:style') {
        style = closing || empty ? undefined : attributes;
        if (!closing && attributes['style:family'] === 'table-cell') {
          styles.cells.set(attributes['style:name']!, {
            data: attributes['style:data-style-name'],
            parent: attributes['style:parent-style-name'],
          });
        }
      } else if (style && name === 'style:table-column-properties') {
        const width = pixels(attributes['style:column-width'] ?? '');
        if (width !== undefined) styles.widths.set(style['style:name']!, width);
      } else if (style && name === 'style:table-properties') {
        if (attributes['table:display'] === 'false') styles.hidden.add(style['style:name']!);
      }
    },
    text(text: string) {
      if (literal) buffer += text;
    },
  };
}

function formatOf(styles: Styles, name: string | undefined): string | undefined {
  // Parents, but never around in a circle.
  for (let depth = 0; name && depth < 8; depth++) {
    const style = styles.cells.get(name);
    if (style?.data) return styles.codes.get(style.data);
    name = style?.parent;
  }
}

/** `2026-12-29T13:05:00` as a serial number. */
function serialOfIso(text: string, date1904: boolean): number | undefined {
  const match = /^(\d{4})-(\d\d)-(\d\d)(?:T(\d\d):(\d\d):(\d\d(?:\.\d+)?))?/.exec(text);
  if (!match) return;
  const [y, m, d, h = 0, min = 0, s = 0] = match.slice(1).map((part) => Number(part ?? 0));
  return serialOf(y!, m, d!, date1904) + (h * 3600 + min * 60 + s) / 86400;
}

/** The cell an element describes, or nothing for one that only carries a style. */
function cellOf(
  attributes: Record<string, string>,
  text: string | undefined,
  format: string | undefined,
  date1904: boolean,
): Cell | undefined {
  const type = attributes['office:value-type'];
  const source = attributes['table:formula'];
  const cell: Cell = { value: null };
  if (source !== undefined) cell.formula = fromFile(fromOpenFormula(source));
  const shown = text ?? '';
  const failed =
    attributes['calcext:value-type'] === 'error' || (source !== undefined && ERROR.test(shown));
  let fallback: string | undefined;
  if (failed) cell.error = ERROR.test(shown) && !shown.startsWith('Err') ? shown : '#VALUE!';
  else if (type === 'float' || type === 'percentage' || type === 'currency') {
    cell.value = Number(attributes['office:value']);
    if (!Number.isFinite(cell.value)) cell.value = null;
    fallback = type === 'percentage' ? '0.00%' : type === 'currency' ? '#,##0.00' : undefined;
  } else if (type === 'date') {
    const date = attributes['office:date-value'] ?? '';
    cell.value = serialOfIso(date, date1904) ?? null;
    fallback = date.includes('T') ? 'yyyy-mm-dd hh:mm:ss' : 'yyyy-mm-dd';
  } else if (type === 'time') {
    const [, h, m, s] = /PT(\d+)H(\d+)M([\d.]+)S/.exec(attributes['office:time-value'] ?? '') ?? [];
    cell.value = h ? (Number(h) * 3600 + Number(m) * 60 + Number(s)) / 86400 : null;
    fallback = 'hh:mm:ss';
  } else if (type === 'boolean') cell.value = attributes['office:boolean-value'] === 'true';
  else if (type === 'string') cell.value = attributes['office:string-value'] ?? shown;
  if (cell.value === null && !cell.error && cell.formula === undefined) return;
  const code = format && format !== 'General' ? format : fallback;
  if (code && validFormat(code)) cell.format = code;
  return cell;
}

function readFrozen(xml: string, sheets: Sheet[]) {
  let tables = false;
  let sheet: Sheet | undefined;
  let item = '';
  const found: Record<string, number> = {};
  scanXml(
    xml,
    ({ name, attributes, closing, empty }) => {
      if (name === 'config:config-item-map-named') {
        tables = !closing && attributes['config:name'] === 'Tables';
      } else if (tables && name === 'config:config-item-map-entry') {
        if (!closing) {
          sheet = sheets.find((s) => s.name === attributes['config:name']);
          for (const key of Object.keys(found)) delete found[key];
          return;
        }
        // Mode 2 is frozen; 1 only splits the window.
        if (sheet && found.HorizontalSplitMode === 2 && found.HorizontalSplitPosition! > 0) {
          sheet.frozenCols = found.HorizontalSplitPosition;
        }
        if (sheet && found.VerticalSplitMode === 2 && found.VerticalSplitPosition! > 0) {
          sheet.frozenRows = found.VerticalSplitPosition;
        }
      } else if (name === 'config:config-item') {
        item = closing || empty ? '' : attributes['config:name']!;
      }
    },
    (text) => {
      if (tables && item) found[item] = Number(text);
    },
  );
}

export function readOds(entries: Entries, maxCells: number): Workbook {
  const read = (name: string) => {
    const bytes = entries.get(name);
    return bytes ? decoder.decode(bytes) : '';
  };
  if (read('META-INF/manifest.xml').includes('encryption-data')) {
    throw new SheetError('password-protected');
  }
  const content = read('content.xml');
  if (!content.includes('<office:spreadsheet')) throw new SheetError('unreadable');

  const styles: Styles = {
    codes: new Map(),
    cells: new Map(),
    widths: new Map(),
    hidden: new Set(),
  };
  const stylesheet = styleReader(styles);
  scanXml(read('styles.xml'), stylesheet.tag, stylesheet.text);
  const automatic = styleReader(styles);

  const book: Workbook = { sheets: [] };
  let cells = 0;
  let sheet: Sheet | undefined;
  let columns: { from: number; count: number; width?: number; style?: string }[] = [];
  let row = 0;
  let col = 0;
  let rowRepeat = 1;
  let line: { col: number; repeat: number; cell: Cell }[] = [];
  let open: Record<string, string> | undefined;
  let paragraphs: string[] = [];
  let paragraph = false;
  let annotation = 0;

  const count = (value: string | undefined) => Math.max(Math.floor(Number(value)) || 1, 1);

  /** The `table:table-column` that covers `at`: they are in order. */
  const columnAt = (at: number) => {
    let low = 0;
    for (let high = columns.length; low < high;) {
      const mid = (low + high) >> 1;
      if (columns[mid]!.from <= at) low = mid + 1;
      else high = mid;
    }
    const column = columns[low - 1];
    return column && at < column.from + column.count ? column : undefined;
  };

  const endCell = () => {
    if (!open || !sheet) return;
    const repeat = count(open['table:number-columns-repeated']);
    const column = columnAt(col);
    const format = formatOf(styles, open['table:style-name'] ?? column?.style);
    const text = paragraphs.length ? paragraphs.join('\n') : undefined;
    const cell = cellOf(open, text, format, !!book.date1904);
    const height = count(open['table:number-rows-spanned']);
    const width = count(open['table:number-columns-spanned']);
    if ((height > 1 || width > 1) && row < MAX_ROWS && col < MAX_COLS) {
      (sheet.merges ??= []).push({
        r0: row,
        c0: col,
        r1: Math.min(row + height, MAX_ROWS) - 1,
        c1: Math.min(col + width, MAX_COLS) - 1,
      });
    }
    const matrixRows = open['table:number-matrix-rows-spanned'];
    const matrixCols = open['table:number-matrix-columns-spanned'];
    if (cell && matrixRows && matrixCols) {
      const last = cellName(row + count(matrixRows) - 1, col + count(matrixCols) - 1);
      cell.array = `${cellName(row, col)}:${last}`;
      cell.unsupported = true;
    }
    if (cell) line.push({ col, repeat, cell });
    col += repeat;
    open = undefined;
  };

  const endRow = () => {
    if (!sheet) return;
    const width = line.reduce((sum, { repeat }) => sum + repeat, 0);
    // A repeated row of repeated cells can stand for billions.
    if (width && (cells += width * rowRepeat) > maxCells) throw new SheetError('too-large');
    for (let r = row; width && r < Math.min(row + rowRepeat, MAX_ROWS); r++) {
      for (const { col: from, repeat, cell } of line) {
        for (let c = from; c < Math.min(from + repeat, MAX_COLS); c++) putCell(sheet, r, c, cell);
      }
    }
    row += rowRepeat;
    line = [];
  };

  const endTable = () => {
    if (!sheet) return;
    // A copy of another file's cells, which LibreOffice keeps for its links: not a sheet.
    if (/^'.*'#/.test(sheet.name)) {
      sheet = undefined;
      return;
    }
    if (sheet.merges) sheet.merges = validMerges(sheet.merges);
    for (const merge of sheet.merges ?? []) {
      sheet.rows = Math.max(sheet.rows, merge.r1 + 1);
      sheet.cols = Math.max(sheet.cols, merge.c1 + 1);
    }
    for (const { from, count: repeat, width } of columns) {
      // A long run of one width is the rest of the sheet, not a choice.
      if (width === undefined || repeat > 256) continue;
      for (let c = from; c < from + repeat && c < Math.max(sheet.cols, 256); c++) {
        (sheet.colWidths ??= {})[c] = width;
      }
    }
    book.sheets.push(sheet);
    sheet = undefined;
  };

  scanXml(
    content,
    (tag) => {
      const { name, attributes, closing, empty } = tag;
      if (!sheet) automatic.tag(tag);
      if (name === 'table:null-date') {
        if (attributes['table:date-value']?.startsWith('1904')) book.date1904 = true;
      } else if (name === 'table:table') {
        if (closing) return endTable();
        sheet = newSheet(attributes['table:name'] ?? `Sheet${book.sheets.length + 1}`);
        if (styles.hidden.has(attributes['table:style-name']!)) sheet.hidden = true;
        columns = [];
        row = 0;
        if (empty) endTable();
      } else if (!sheet) return;
      else if (name === 'table:table-column') {
        if (closing) return;
        const last = columns.at(-1);
        if (last && last.from + last.count >= MAX_COLS) return;
        columns.push({
          from: last ? last.from + last.count : 0,
          count: count(attributes['table:number-columns-repeated']),
          width: styles.widths.get(attributes['table:style-name']!),
          style: attributes['table:default-cell-style-name'],
        });
      } else if (name === 'table:table-row') {
        if (!closing) {
          col = 0;
          rowRepeat = count(attributes['table:number-rows-repeated']);
        }
        if (closing || empty) endRow();
      } else if (name === 'table:table-cell' || name === 'table:covered-table-cell') {
        if (!closing) {
          open = attributes;
          paragraphs = [];
        }
        if (closing || empty) endCell();
      } else if (!open) return;
      else if (name === 'office:annotation') annotation += closing ? -1 : empty ? 0 : 1;
      else if (annotation) return;
      else if (name === 'text:p') {
        if (!closing) paragraphs.push('');
        paragraph = !closing && !empty;
      } else if (paragraph && !closing) {
        const add =
          name === 'text:s'
            ? ' '.repeat(Math.min(count(attributes['text:c']), 32_767))
            : name === 'text:tab'
              ? '\t'
              : name === 'text:line-break'
                ? '\n'
                : '';
        paragraphs[paragraphs.length - 1] += add;
      }
    },
    (text) => {
      if (!sheet) automatic.text(text);
      else if (paragraph && !annotation) paragraphs[paragraphs.length - 1] += text;
    },
  );
  // Styles can only be read before the first sheet; all of them come before the body.
  if (!book.sheets.length) throw new SheetError('unreadable');
  readFrozen(read('settings.xml'), book.sheets);
  return book;
}

const NAMESPACES = ['office', 'table', 'text', 'style', 'config']
  .map((name) => `xmlns:${name}="urn:oasis:names:tc:opendocument:xmlns:${name}:1.0"`)
  .concat(
    'xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0"',
    'xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"',
    'xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2"',
    'xmlns:msoxl="http://schemas.microsoft.com/office/excel/formula"',
    'xmlns:calcext="urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0"',
    'xmlns:np="urn:notepad-app:spreadsheet"',
  )
  .join(' ');

const documentXml = (root: string, body: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<office:${root} ${NAMESPACES} office:version="1.2">${body}</office:${root}>`;

/** A paragraph per line; spaces that XML readers would collapse are spelled out. */
const paragraphs = (text: string) =>
  text
    .split('\n')
    .map((line) => {
      const inner = escapeXml(line)
        .replace(/^ | $| {2,}/g, (spaces) => `<text:s text:c="${spaces.length}"/>`)
        .replaceAll('\t', '<text:tab/>');
      return `<text:p>${inner}</text:p>`;
    })
    .join('');

/** A raw tab or line break in an attribute is read back as a space. */
const attributeXml = (text: string) =>
  escapeXml(text).replaceAll('\t', '&#9;').replaceAll('\n', '&#10;');

function valueXml(cell: Cell, book: Workbook): [attributes: string, content: string] {
  const { value, format, error } = cell;
  const shown = () => paragraphs(display(cell, book));
  if (error) {
    return [
      ' office:value-type="string" office:string-value="" calcext:value-type="error"',
      shown(),
    ];
  }
  if (typeof value === 'number') {
    const parts =
      isDateFormat(format) && value >= 61 && Number.isInteger(value)
        ? dateParts(value, book.date1904)
        : undefined;
    if (parts) {
      const date = [parts.y, parts.m, parts.d].map((n) => String(n).padStart(2, '0')).join('-');
      return [` office:value-type="date" office:date-value="${date}"`, shown()];
    }
    const type = format?.includes('%') ? 'percentage' : 'float';
    return [` office:value-type="${type}" office:value="${value}"`, shown()];
  }
  if (typeof value === 'boolean') {
    return [` office:value-type="boolean" office:boolean-value="${value}"`, shown()];
  }
  if (typeof value === 'string') {
    // Excel loses the tabs of a paragraph, though not those of the value.
    const exact = value.includes('\t') ? ` office:string-value="${attributeXml(value)}"` : '';
    return [` office:value-type="string"${exact}`, paragraphs(value)];
  }
  return ['', ''];
}

/** Cells covered by merges, at most as many as a workbook can hold. */
function mergeMap(sheet: Sheet, limit: number) {
  const spans = new Map<number, string>();
  let area = 0;
  for (const { r0, c0, r1, c1 } of sheet.merges ?? []) {
    area += (r1 - r0 + 1) * (c1 - c0 + 1);
    if (area > limit) throw new SheetError('too-large', 'Too many merged cells to save');
    for (let row = r0; row <= r1; row++) {
      for (let col = c0; col <= c1; col++) spans.set(row * MAX_COLS + col, '');
    }
    spans.set(
      r0 * MAX_COLS + c0,
      ` table:number-columns-spanned="${c1 - c0 + 1}" table:number-rows-spanned="${r1 - r0 + 1}"`,
    );
  }
  return spans;
}

/** Rows and columns of an array formula's range, e.g. `A1:B3`. */
function arraySize(range: string): [rows: number, cols: number] {
  const [first, last = first] = range.split(':').map((corner) => {
    const [, letters = 'A', digits = '1'] = /^\$?([A-Z]+)\$?(\d+)$/i.exec(corner) ?? [];
    return [Number(digits), colIndex(letters)] as const;
  });
  return [last![0] - first![0] + 1, last![1] - first![1] + 1];
}

const repeated = (kind: 'columns' | 'rows', count: number) =>
  count > 1 ? ` table:number-${kind}-repeated="${count}"` : '';

export async function writeOds(book: Workbook, maxCells: number): Promise<Uint8Array<ArrayBuffer>> {
  const cellStyles = new Map<string, string>();
  const widthStyles = new Map<number, string>();
  let styles = '';
  const cellStyle = (format: string) => {
    let name = cellStyles.get(format);
    if (!name) {
      const n = cellStyles.size + 1;
      cellStyles.set(format, (name = `ce${n}`));
      styles +=
        writeDataStyle(format, `N${n}`) +
        `<style:style style:name="${name}" style:family="table-cell" style:data-style-name="N${n}"/>`;
    }
    return name;
  };
  const widthStyle = (width: number) => {
    let name = widthStyles.get(width);
    if (!name) {
      widthStyles.set(width, (name = `co${widthStyles.size + 1}`));
      styles +=
        `<style:style style:name="${name}" style:family="table-column">` +
        `<style:table-column-properties style:column-width="${(width / 96).toFixed(4)}in"/></style:style>`;
    }
    return name;
  };

  let tables = '';
  let settings = '';
  for (const sheet of book.sheets) {
    const spans = mergeMap(sheet, maxCells);
    const rows = new Map<number, Map<number, Cell | undefined>>();
    const at = (row: number, col: number, cell: Cell | undefined) => {
      let line = rows.get(row);
      if (!line) rows.set(row, (line = new Map()));
      if (cell || !line.has(col)) line.set(col, cell);
    };
    eachCell(sheet, (cell, row, col) => at(row, col, cell));
    for (const key of spans.keys()) at(Math.floor(key / MAX_COLS), key % MAX_COLS, undefined);

    const widths = Object.entries(sheet.colWidths ?? {})
      .map(([col, width]) => [Number(col), width] as const)
      .sort((a, b) => a[0] - b[0]);
    let columns = '';
    let next = 0;
    for (const [col, width] of widths) {
      if (col > next) columns += `<table:table-column${repeated('columns', col - next)}/>`;
      columns += `<table:table-column table:style-name="${widthStyle(width)}"/>`;
      next = col + 1;
    }
    let last = next;
    for (const line of rows.values()) for (const col of line.keys()) last = Math.max(last, col + 1);
    if (last > next || !next) {
      columns += `<table:table-column${repeated('columns', Math.max(last - next, 1))}/>`;
    }

    let body = '';
    let row = 0;
    for (const index of [...rows.keys()].sort((a, b) => a - b)) {
      if (index > row) {
        body += `<table:table-row${repeated('rows', index - row)}><table:table-cell/></table:table-row>`;
      }
      let col = 0;
      let cellsXml = '';
      for (const [c, cell] of [...rows.get(index)!].sort((a, b) => a[0] - b[0])) {
        if (c > col) cellsXml += `<table:table-cell${repeated('columns', c - col)}/>`;
        const span = spans.get(index * MAX_COLS + c);
        const tagName = span === '' ? 'table:covered-table-cell' : 'table:table-cell';
        let attributes = span ?? '';
        let content = '';
        if (cell) {
          const saved = cell.formula === undefined ? 'value' : savedAs(cell);
          const written: Cell =
            saved === 'formula'
              ? cell
              : saved === 'text'
                ? { value: `=${cell.formula}`, format: cell.format }
                : { value: cell.value, format: cell.format, error: cell.error };
          if (cell.format) attributes += ` table:style-name="${cellStyle(cell.format)}"`;
          if (written.formula !== undefined) {
            const formula = toOpenFormula(written.formula);
            attributes += ` table:formula="${attributeXml(formula)}"`;
          }
          if (written.array) {
            const [height, width] = arraySize(written.array);
            attributes +=
              ` table:number-matrix-rows-spanned="${height}"` +
              ` table:number-matrix-columns-spanned="${width}"`;
          }
          const [value, text] = valueXml(written, book);
          attributes += value;
          content = text;
        }
        cellsXml += content
          ? `<${tagName}${attributes}>${content}</${tagName}>`
          : `<${tagName}${attributes}/>`;
        col = c + 1;
      }
      body += `<table:table-row>${cellsXml}</table:table-row>`;
      row = index + 1;
    }
    const name = escapeXml(sheet.name);
    tables +=
      `<table:table table:name="${name}" table:style-name="${sheet.hidden ? 'hidden' : 'shown'}">` +
      `${columns}${body || '<table:table-row><table:table-cell/></table:table-row>'}</table:table>`;

    const { frozenRows = 0, frozenCols = 0 } = sheet;
    if (frozenRows || frozenCols) {
      const item = (key: string, type: string, value: number) =>
        `<config:config-item config:name="${key}" config:type="${type}">${value}</config:config-item>`;
      settings +=
        `<config:config-item-map-entry config:name="${name}">` +
        item('HorizontalSplitMode', 'short', frozenCols ? 2 : 0) +
        item('HorizontalSplitPosition', 'int', frozenCols) +
        item('VerticalSplitMode', 'short', frozenRows ? 2 : 0) +
        item('VerticalSplitPosition', 'int', frozenRows) +
        item('PositionRight', 'int', frozenCols) +
        item('PositionBottom', 'int', frozenRows) +
        '</config:config-item-map-entry>';
    }
  }

  for (const [name, display] of [
    ['shown', true],
    ['hidden', false],
  ] as const) {
    styles +=
      `<style:style style:name="${name}" style:family="table">` +
      `<style:table-properties table:display="${display}"/></style:style>`;
  }
  const calculation = book.date1904
    ? '<table:calculation-settings><table:null-date table:date-value="1904-01-01"/></table:calculation-settings>'
    : '';
  const manifest = ['content.xml', 'styles.xml', 'settings.xml']
    .map(
      (path) =>
        `<manifest:file-entry manifest:full-path="${path}" manifest:media-type="text/xml"/>`,
    )
    .join('');
  const encoder = new TextEncoder();
  const files: [string, string][] = [
    // First and uncompressed, so that the type can be read from the file's first bytes.
    ['mimetype', ODS_MIME],
    [
      'content.xml',
      documentXml(
        'document-content',
        `<office:automatic-styles>${styles}</office:automatic-styles>` +
          `<office:body><office:spreadsheet>${calculation}${tables}</office:spreadsheet></office:body>`,
      ),
    ],
    ['styles.xml', documentXml('document-styles', '')],
    [
      'settings.xml',
      documentXml(
        'document-settings',
        '<office:settings><config:config-item-set config:name="ooo:view-settings">' +
          '<config:config-item-map-indexed config:name="Views"><config:config-item-map-entry>' +
          `<config:config-item-map-named config:name="Tables">${settings}</config:config-item-map-named>` +
          '</config:config-item-map-entry></config:config-item-map-indexed>' +
          '</config:config-item-set></office:settings>',
      ),
    ],
    [
      'META-INF/manifest.xml',
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
        '<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">' +
        `<manifest:file-entry manifest:full-path="/" manifest:media-type="${ODS_MIME}"/>${manifest}</manifest:manifest>`,
    ],
  ];
  return zip(
    new Map(files.map(([name, text]) => [name, encoder.encode(text)])),
    (name) => name === 'mimetype',
  );
}
