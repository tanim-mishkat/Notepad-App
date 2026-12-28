import { beforeEach, describe, expect, it } from 'vitest';
import { dropDraft, leaveDraft, wantDraft, wantedDraft } from './drafts';
import { editReducer, initialEdits } from './edits';

const SOURCE = { width: 400, height: 300 };
const BYTES = { size: 1200, type: 'image/jpeg' };
const turned = editReducer(initialEdits(SOURCE), { type: 'rotate' });

beforeEach(() => {
  dropDraft('a');
  dropDraft('b');
});

describe('drafts', () => {
  it('gives edits back only once they are asked for', () => {
    leaveDraft('a', turned, BYTES);
    // Left, not wanted: opening the picture again shows it as it is.
    expect(wantedDraft('a', SOURCE, BYTES)).toBeUndefined();

    wantDraft('a');
    expect(wantedDraft('a', SOURCE, BYTES)).toBe(turned);
    // Reading does not use them up; opening does, by dropping them.
    expect(wantedDraft('a', SOURCE, BYTES)).toBe(turned);
    dropDraft('a');
    expect(wantedDraft('a', SOURCE, BYTES)).toBeUndefined();
  });

  it('keeps them to the picture they were made on', () => {
    leaveDraft('a', turned, BYTES);
    wantDraft('b');
    expect(wantedDraft('a', SOURCE, BYTES)).toBeUndefined();
    wantDraft('a');
    expect(wantedDraft('b', SOURCE, BYTES)).toBeUndefined();

    // The same item with other bytes under it is another picture.
    expect(wantedDraft('a', { width: 300, height: 400 }, BYTES)).toBeUndefined();
    expect(wantedDraft('a', { width: 400, height: 301 }, BYTES)).toBeUndefined();
    expect(wantedDraft('a', SOURCE, { ...BYTES, size: 1201 })).toBeUndefined();
    expect(wantedDraft('a', SOURCE, { ...BYTES, type: 'image/png' })).toBeUndefined();
    expect(wantedDraft('a', SOURCE, new Blob([new Uint8Array(1200)], BYTES))).toBe(turned);
  });

  it('holds one picture at a time, the last that was left', () => {
    leaveDraft('a', turned, BYTES);
    leaveDraft('b', turned, BYTES);
    wantDraft('a');
    wantDraft('b');
    expect(wantedDraft('a', SOURCE, BYTES)).toBeUndefined();
    expect(wantedDraft('b', SOURCE, BYTES)).toBe(turned);
  });
});
