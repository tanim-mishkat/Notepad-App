import { MIME, readText } from './shared';
import type { Convert } from './registry';

const txtToMd: Convert = async (input) => new Blob([await readText(input)], { type: MIME.md });

export default txtToMd;
