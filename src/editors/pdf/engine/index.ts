// The PDF engine. Everything runs on the device. The libraries load when first used: viewing
// needs pdf.js alone, and pdf-lib comes with the first change.
import { toPlainText } from './text';
import * as view from './render';
import { enqueue } from './queue';
import {
  toPdfError,
  type CompressOptions,
  type FormField,
  type ImagesToPdfOptions,
  type Mark,
  type PageRef,
  type PageSize,
  type PdfDocument,
  type PdfInfo,
} from './types';

export { PdfError } from './types';
export type * from './types';

const guard = <T>(job: Promise<T>) =>
  job.catch((error) => {
    throw toPdfError(error);
  });

export const info = (pdf: Blob, password?: string): Promise<PdfInfo> =>
  guard(view.info(pdf, password));

export const open = (pdf: Blob, password?: string): Promise<PdfDocument> =>
  guard(view.open(pdf, password));

export const pageToImage = (
  pdf: Blob,
  page: number,
  options: { format: 'jpeg' | 'png'; dpi: number },
  signal?: AbortSignal,
): Promise<Blob> => enqueue(() => view.pageToImage(pdf, page, options, signal), signal);

export const extractText = (pdf: Blob, signal?: AbortSignal): Promise<string[]> =>
  enqueue(() => view.extractPages(pdf, toPlainText, signal), signal);

export const assemble = (sources: Blob[], pages: PageRef[], signal?: AbortSignal): Promise<Blob> =>
  enqueue(async () => (await import('./pages')).assemble(sources, pages, signal), signal);

export const resizePages = (pdf: Blob, size: PageSize, signal?: AbortSignal): Promise<Blob> =>
  enqueue(async () => (await import('./pages')).resizePages(pdf, size, signal), signal);

export const imagesToPdf = (
  images: Blob[],
  options: ImagesToPdfOptions,
  signal?: AbortSignal,
): Promise<Blob> =>
  enqueue(async () => (await import('./images')).imagesToPdf(images, options, signal), signal);

export const compress = (
  pdf: Blob,
  options: CompressOptions,
  signal?: AbortSignal,
): Promise<{ blob: Blob; changed: boolean }> =>
  enqueue(async () => (await import('./compress')).compress(pdf, options, signal), signal);

export const applyMarks = (
  pdf: Blob,
  marks: Mark[],
  options?: { flatten?: boolean },
  signal?: AbortSignal,
): Promise<Blob> =>
  enqueue(async () => (await import('./marks')).applyMarks(pdf, marks, options, signal), signal);

export const readForm = (pdf: Blob): Promise<FormField[]> =>
  enqueue(async () => (await import('./form')).readForm(pdf));

export const fillForm = (
  pdf: Blob,
  values: Record<string, string | boolean | string[]>,
  options?: { flatten?: boolean },
  signal?: AbortSignal,
): Promise<Blob> =>
  enqueue(async () => (await import('./form')).fillForm(pdf, values, options, signal), signal);
