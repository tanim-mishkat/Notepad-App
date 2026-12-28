import { markdownFromHtml } from './fromHtml';
import { readText } from './shared';
import type { Convert } from './registry';

const htmlToMd: Convert = async (input) => markdownFromHtml(await readText(input));

export default htmlToMd;
