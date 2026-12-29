import { describe, expect, it } from 'vitest';
import { DocError, toDocError, type DocErrorCode } from './errors';
import { noticeOf } from './notice';

describe('noticeOf', () => {
  it.each<[DocErrorCode, string, string, boolean]>([
    ['unreadable', 'a.docx', 'Could not read this document.', true],
    ['too-large', 'a.docx', 'Document too large for this device.', true],
    ['protected', 'a.docx', 'This document is locked with a password.', false],
    ['format', 'a.docx', 'Only .docx files can be shown here.', false],
    ['format', 'a.doc', 'Only .docx files can be shown here.', false],
    // Of a format this screen does not show, "cannot be read" would be the wrong word.
    ['unreadable', 'a.odt', 'Only .docx files can be shown here.', false],
    ['unreadable', 'a.rtf', 'Only .docx files can be shown here.', false],
    ['too-large', 'a.doc', 'Document too large for this device.', true],
    ['protected', 'a.DOC', 'This document is locked with a password.', false],
  ])('says of %s in %s: %s', (code, name, message, problem) => {
    const notice = noticeOf(new DocError(code), name);
    expect(notice).toMatchObject({ message, problem });
    expect(!!notice.locked).toBe(code === 'protected');
  });

  it('says an empty document is empty, which is no fault', () => {
    expect(noticeOf('empty', 'a.docx')).toEqual({
      message: 'This document is empty.',
      problem: false,
    });
  });
});

describe('toDocError', () => {
  it("keeps the reader's own error and names any other unreadable", () => {
    const locked = new DocError('protected');
    expect(toDocError(locked)).toBe(locked);
    expect(toDocError(new TypeError('x')).code).toBe('unreadable');
    expect(toDocError(undefined).code).toBe('unreadable');
    expect(toDocError(locked).name).toBe('DocError');
  });
});
