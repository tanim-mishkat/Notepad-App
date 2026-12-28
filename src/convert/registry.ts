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

// Add a format here: one line, one lazy module in this folder.
const CONVERTERS: Converter[] = [
  { from: 'md', to: 'pdf', load: () => import('./mdToPdf') },
  { from: 'md', to: 'docx', load: () => import('./mdToDocx') },
  { from: 'md', to: 'md', load: () => import('./mdToMd') },
  { from: 'md', to: 'txt', load: () => import('./mdToTxt') },
  { from: 'md', to: 'html', load: () => import('./mdToHtml') },
  { from: 'txt', to: 'md', load: () => import('./txtToMd') },
  { from: 'html', to: 'md', load: () => import('./htmlToMd') },
  { from: 'docx', to: 'md', load: () => import('./docxToMd') },
];

const LABELS: Record<Format, string> = {
  md: 'Markdown',
  txt: 'Text',
  html: 'HTML',
  pdf: 'PDF',
  docx: 'Word',
  xlsx: 'Excel',
  csv: 'CSV',
};

/** Other spellings of a format the registry knows under one name. */
const ALIASES: Record<Format, Format> = { markdown: 'md', htm: 'html', jpeg: 'jpg' };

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
