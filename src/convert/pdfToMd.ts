import { pagesOf } from './pdfToTxt';
import { MIME } from './shared';
import type { Convert } from './registry';

/** Keeps the text from being read as Markdown: no heading or list is invented. */
const escape = (text: string) =>
  text
    .replace(/[\\`*_[\]<~|]|&(?=#?\w+;)/g, '\\$&')
    .replace(/^[ \t]+/gm, '')
    .replace(/^([#>+=-])/gm, '\\$1')
    .replace(/^(\d{1,9})([.)])/gm, '$1\\$2');

/** Plain paragraphs, with a rule between pages: headings are not guessed. */
const pdfToMd: Convert = async (input) => {
  const pages = (await pagesOf(input)).map(escape);
  return new Blob([`${pages.join('\n\n---\n\n')}\n`], { type: MIME.md });
};

export default pdfToMd;
