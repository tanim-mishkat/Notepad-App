import { baseName, extOf } from '../db/kinds';

/** Lower-case file extension without the dot. A note's text is `md`. */
export type Format = string;

/** Turns the bytes of one format into the bytes of another. `name` has no extension. */
export type Convert = (input: Blob, name: string) => Promise<Blob>;

interface Converter {
  from: Format;
  to: Format;
  /** The module is fetched only when the conversion is used. */
  load: () => Promise<{ default: Convert }>;
}

const IMAGE_TARGETS = ['jpg', 'png', 'webp', 'avif'] as const;
// `jpeg` and `jfif` are read as `jpg`, see `ALIASES`.
const IMAGE_SOURCES = ['jpg', 'png', 'webp', 'avif', 'gif', 'bmp', 'svg', 'heic', 'heif'];

/** Every image into every other image format. */
const IMAGE_CONVERTERS: Converter[] = IMAGE_SOURCES.flatMap((from) =>
  IMAGE_TARGETS.filter((to) => to !== from).map((to) => ({
    from,
    to,
    load: async () => ({ default: (await import('./imageConvert')).imageTo(to) }),
  })),
);

const SHEET_SOURCES = ['xlsx', 'xlsm', 'xlsb', 'xls', 'ods', 'csv', 'tsv'];
/** In menu order. */
const SHEET_TARGETS = [
  'pdf',
  'xlsx',
  'csv',
  'ods',
  'xls',
  'tsv',
  'json',
  'html',
  'md',
  'txt',
] as const;

const sheetLoader = (from: Format, to: (typeof SHEET_TARGETS)[number]): Converter['load'] => {
  if (to === 'pdf')
    return async () => ({ default: (await import('./sheetToPdf')).sheetToPdf(from) });
  if (to === 'md')
    return async () => ({ default: (await import('./sheetToText')).sheetToMd(from) });
  if (to === 'txt') {
    return async () => ({ default: (await import('./sheetToText')).sheetToTxt(from) });
  }
  return async () => ({ default: (await import('./sheetConvert')).sheetTo(from, to) });
};

/** Every spreadsheet into every other spreadsheet and text format. */
const SHEET_CONVERTERS: Converter[] = SHEET_SOURCES.flatMap((from) =>
  SHEET_TARGETS.filter((to) => to !== from).map((to) => ({
    from,
    to,
    load: sheetLoader(from, to),
  })),
);

/** Conversions done one after the other. */
const chain =
  (...steps: Converter['load'][]): Converter['load'] =>
  async () => {
    const runs = await Promise.all(steps.map(async (load) => (await load()).default));
    return {
      default: async (input, name) => {
        let blob = input;
        for (const run of runs) blob = await run(blob, name);
        return blob;
      },
    };
  };

const docxVia = (load: Converter['load']) => chain(() => import('./docxToMd'), load);

// Add a format here: one line, one lazy module in this folder.
const CONVERTERS: Converter[] = [
  { from: 'md', to: 'pdf', load: () => import('./mdToPdf') },
  { from: 'md', to: 'docx', load: () => import('./mdToDocx') },
  { from: 'md', to: 'md', load: () => import('./mdToMd') },
  { from: 'md', to: 'txt', load: () => import('./mdToTxt') },
  { from: 'md', to: 'html', load: () => import('./mdToHtml') },
  { from: 'txt', to: 'md', load: () => import('./txtToMd') },
  { from: 'html', to: 'md', load: () => import('./htmlToMd') },
  { from: 'docx', to: 'pdf', load: docxVia(() => import('./mdToPdf')) },
  { from: 'docx', to: 'md', load: () => import('./docxToMd') },
  { from: 'docx', to: 'html', load: docxVia(() => import('./mdToHtml')) },
  { from: 'docx', to: 'txt', load: docxVia(() => import('./mdToTxt')) },
  ...SHEET_CONVERTERS,
  ...IMAGE_CONVERTERS,
];

const LABELS: Record<Format, string> = {
  md: 'Markdown',
  txt: 'Text',
  html: 'HTML',
  pdf: 'PDF',
  docx: 'Word',
  xlsx: 'Excel',
  xls: 'Excel 97–2003',
  ods: 'OpenDocument',
  csv: 'CSV',
  tsv: 'TSV',
  json: 'JSON',
  jpg: 'JPEG',
  webp: 'WebP',
};

/** Other spellings of a format the registry knows under one name. */
const ALIASES: Record<Format, Format> = { markdown: 'md', htm: 'html', jpeg: 'jpg', jfif: 'jpg' };

export const formatOf = (name: string): Format => {
  const ext = extOf(name);
  return ALIASES[ext] ?? ext;
};

export const formatLabel = (format: Format): string => LABELS[format] ?? format.toUpperCase();

/** Formats a file of this format can be turned into, in menu order. */
export const targetsFor = (from: Format): Format[] =>
  CONVERTERS.filter((converter) => converter.from === from).map((converter) => converter.to);

/** Converts `file` (its format comes from its name) and names the result after it. */
export async function convert(file: File, to: Format): Promise<File> {
  const from = formatOf(file.name);
  const converter = CONVERTERS.find((entry) => entry.from === from && entry.to === to);
  if (!converter) throw new Error('Conversion not supported');
  const run = (await converter.load()).default;
  const stem = baseName(file.name);
  const blob = await run(file, stem);
  return new File([blob], `${stem}.${to}`, { type: blob.type });
}
