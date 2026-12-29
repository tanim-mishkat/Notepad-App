import { imagesToPdf } from '../editors/pdf/engine';
import type { Convert } from './registry';

/** One picture on a page of its own size. */
const imageToPdf: Convert = (input) => imagesToPdf([input], { page: 'fit' });

export default imageToPdf;
