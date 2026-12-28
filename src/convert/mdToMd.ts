import { MIME } from './shared';
import type { Convert } from './registry';

const mdToMd: Convert = async (input) => new Blob([input], { type: MIME.md });

export default mdToMd;
