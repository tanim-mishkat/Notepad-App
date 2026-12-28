import mammoth from 'mammoth';
import { markdownFromHtml } from './fromHtml';
import type { Convert } from './registry';

// The styles `mdToDocx` writes, so a note exported to Word comes back as it was.
const STYLE_MAP = [
  "p[style-name='Code'] => pre:separator('\\n')",
  "p[style-name='Quote'] => blockquote > p:fresh",
  "r[style-name='Code Char'] => code",
];

const docxToMd: Convert = async (input) => {
  const arrayBuffer = await input.arrayBuffer();
  // The browser build reads `arrayBuffer`, the Node build (tests) reads `buffer`.
  const source = { arrayBuffer, buffer: arrayBuffer } as unknown as { arrayBuffer: ArrayBuffer };
  const { value } = await mammoth.convertToHtml(source, {
    styleMap: STYLE_MAP,
    // Pictures are dropped unread; the sanitizer keeps their alt text.
    convertImage: mammoth.images.imgElement(async () => ({ src: '' })),
  });
  return markdownFromHtml(value);
};

export default docxToMd;
