import { extractText, PdfError } from '../editors/pdf/engine';
import { MIME } from './shared';
import type { Convert } from './registry';

/** The text of each page that has any. */
export async function pagesOf(input: Blob): Promise<string[]> {
  const pages = (await extractText(input)).filter(Boolean);
  if (!pages.length) throw new PdfError('no-text');
  return pages;
}

const pdfToTxt: Convert = async (input) =>
  new Blob([`${(await pagesOf(input)).join('\n\n')}\n`], { type: MIME.txt });

export default pdfToTxt;
