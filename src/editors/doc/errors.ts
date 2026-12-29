const MESSAGES = {
  unreadable: 'Could not read this document',
  protected: 'This document is locked with a password',
  'too-large': 'Document too large for this device',
  // A Word file of another make, whatever its name says.
  format: 'Only .docx files can be shown here',
};

export type DocErrorCode = keyof typeof MESSAGES;

/** The only error the document reader throws. Its message can be shown as it is. */
export class DocError extends Error {
  readonly code: DocErrorCode;

  constructor(code: DocErrorCode) {
    super(MESSAGES[code]);
    this.name = 'DocError';
    this.code = code;
  }
}

export const toDocError = (error: unknown) =>
  error instanceof DocError ? error : new DocError('unreadable');
