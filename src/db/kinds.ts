import type { Kind } from './types';

const EXTENSIONS: Partial<Record<Kind, string[]>> = {
  note: ['md', 'markdown', 'txt'],
  doc: ['docx', 'doc', 'odt', 'rtf'],
  sheet: ['xlsx', 'xlsm', 'xlsb', 'xls', 'csv', 'tsv', 'ods'],
  pdf: ['pdf'],
  image: [
    'png',
    'jpg',
    'jpeg',
    'webp',
    'gif',
    'bmp',
    'svg',
    'avif',
    'heic',
    'heif',
    'tif',
    'tiff',
    'ico',
  ],
};

const MIME_TYPES: Partial<Record<Kind, string[]>> = {
  note: ['text/markdown', 'text/plain'],
  doc: [
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.oasis.opendocument.text',
    'application/rtf',
    'text/rtf',
  ],
  sheet: [
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-excel.sheet.macroenabled.12',
    'application/vnd.ms-excel.sheet.binary.macroenabled.12',
    'application/vnd.oasis.opendocument.spreadsheet',
    'text/csv',
    'text/tab-separated-values',
  ],
  pdf: ['application/pdf'],
};

const invert = (table: Partial<Record<Kind, string[]>>) =>
  new Map(
    Object.entries(table).flatMap(([kind, keys]) =>
      keys.map((key) => [key, kind as Kind] as const),
    ),
  );

const byExtension = invert(EXTENSIONS);
const byMime = invert(MIME_TYPES);

// A leading dot (".env") or a dot followed by spaces ("Dr. Smith") is not an extension.
const EXTENSION = /^(.+)\.([^.\s]+)$/s;

export const extOf = (name: string): string => EXTENSION.exec(name)?.[2].toLowerCase() ?? '';

export const baseName = (name: string): string => EXTENSION.exec(name)?.[1] ?? name;

/** File picker filter for a kind: its extensions and MIME types. */
export const acceptFor = (kind: Kind): string =>
  [
    ...(EXTENSIONS[kind] ?? []).map((ext) => `.${ext}`),
    // Any image is one, listed or not, as in `kindFromFile`.
    ...(kind === 'image' ? ['image/*'] : (MIME_TYPES[kind] ?? [])),
  ].join(',');

export function kindFromFile(name: string, mime?: string | null): Kind {
  const type = mime?.toLowerCase() ?? '';
  return (
    byExtension.get(extOf(name)) ??
    byMime.get(type) ??
    (type.startsWith('image/') ? 'image' : 'file')
  );
}
