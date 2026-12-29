// What is said of a document that is not shown. Pure.
import type { DocError } from './errors';

export interface Notice {
  message: string;
  /** Something went wrong, as against a file that is simply not for this screen. */
  problem: boolean;
  locked?: boolean;
}

/** Said of a file whose bytes are neither here nor to be had. */
export const NO_BYTES = 'This file is empty. Import it again.';

const isDocx = (name: string) => /\.docx$/i.test(name);

export function noticeOf(why: 'empty' | DocError, name: string): Notice {
  if (why === 'empty') return { message: 'This document is empty.', problem: false };
  // A `.doc`, `.odt` or `.rtf` that cannot be read was never going to be shown.
  const code = why.code === 'unreadable' && !isDocx(name) ? 'format' : why.code;
  const message = code === why.code ? `${why.message}.` : 'Only .docx files can be shown here.';
  if (code === 'protected') return { message, problem: false, locked: true };
  return { message, problem: code !== 'format' };
}
