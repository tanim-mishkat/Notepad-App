import { decodeText } from '../db/text';
import { markdownFromHtml } from './fromHtml';
import type { Convert } from './registry';

/** The page's own `<meta charset>` or `http-equiv` wins; a BOM wins over both. */
function decodeHtml(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const bom = bytes[0] === 0xef || bytes[0] === 0xfe || bytes[0] === 0xff;
  const head = new TextDecoder('windows-1252').decode(bytes.subarray(0, 4096));
  const label = /<meta\s[^>]*?charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(head)?.[1];
  // A page that says UTF-16 in readable ASCII is not UTF-16.
  if (label && !bom && !/^utf-?(8|16)/i.test(label)) {
    try {
      return new TextDecoder(label).decode(bytes).replaceAll('\0', '');
    } catch {
      // Not an encoding the platform knows.
    }
  }
  return decodeText(buffer);
}

const htmlToMd: Convert = async (input) => markdownFromHtml(decodeHtml(await input.arrayBuffer()));

export default htmlToMd;
