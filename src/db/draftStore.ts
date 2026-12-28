import { fingerprint } from './fingerprint';

// Unsaved note text, kept in localStorage because it must survive a page that dies
// before IndexedDB commits. Each open editor has its own slot, so one editor can
// never overwrite or clear text that only another one holds.
export interface Draft {
  text: string;
  /** Fingerprints of the stored texts the draft was typed against. */
  bases: string[];
  /** Id of the note this text becomes if it has to be kept as a copy. */
  copyId: string;
}

export interface DraftRef {
  key: string;
  noteId: string;
  /** The stored JSON, to detect a draft that changed in the meantime. */
  raw: string;
  draft: Draft;
}

const PREFIX = 'draft:';
const EPOCH = 'drafts:epoch';

export const draftKey = (noteId: string, editorId: string) => `${PREFIX}${noteId}:${editorId}`;

function parse(raw: string): Draft | null {
  try {
    const draft = JSON.parse(raw) as Partial<Draft> | null;
    const valid =
      draft &&
      typeof draft.text === 'string' &&
      typeof draft.copyId === 'string' &&
      Array.isArray(draft.bases);
    return valid ? (draft as Draft) : null;
  } catch {
    return null;
  }
}

function draftKeys(): string[] {
  try {
    return Object.keys(localStorage).filter((key) => key.startsWith(PREFIX));
  } catch {
    return [];
  }
}

/** Every readable draft, or only those of one note. */
export function listDrafts(noteId?: string): DraftRef[] {
  const found: DraftRef[] = [];
  for (const key of draftKeys()) {
    const owner = key.slice(PREFIX.length).split(':')[0];
    if (noteId !== undefined && owner !== noteId) continue;
    const raw = localStorage.getItem(key);
    const draft = raw === null ? null : parse(raw);
    if (raw !== null && draft) found.push({ key, noteId: owner, raw, draft });
  }
  return found;
}

export const countDrafts = () => listDrafts().length;

/** True when the draft was typed against `stored`, so it can simply be applied. */
export const draftFits = (draft: Draft, stored: string) =>
  draft.bases.includes(fingerprint(stored));

/** Returns false when storage is full or blocked. */
export function writeDraft(
  key: string,
  text: string,
  bases: (string | undefined)[],
  copyId: string,
): boolean {
  const known = bases.filter((base) => base !== undefined).map(fingerprint);
  try {
    localStorage.setItem(key, JSON.stringify({ text, bases: known, copyId } satisfies Draft));
    return true;
  } catch {
    return false;
  }
}

function remove(keys: string[]) {
  try {
    for (const key of keys) localStorage.removeItem(key);
  } catch {
    // Nothing to remove.
  }
}

export const removeDraft = (key: string) => remove([key]);

/** Removes a draft that was dealt with, unless it has been rewritten since it was read. */
export function dropDraft({ key, raw }: Pick<DraftRef, 'key' | 'raw'>) {
  try {
    if (localStorage.getItem(key) === raw) localStorage.removeItem(key);
  } catch {
    // Nothing to drop.
  }
}

export function clearDraftsOf(noteIds: string[]) {
  const gone = new Set(noteIds);
  remove(draftKeys().filter((key) => gone.has(key.slice(PREFIX.length).split(':')[0])));
}

/** Changes whenever this device is erased; an editor opened before must drop its text. */
export function draftEpoch(): string | null {
  try {
    return localStorage.getItem(EPOCH);
  } catch {
    return null;
  }
}

/** Erases every draft and tells open editors, in any tab, not to bring theirs back. */
export function resetDrafts() {
  remove(draftKeys());
  try {
    localStorage.setItem(EPOCH, crypto.randomUUID());
  } catch {
    // Storage is blocked, so there are no drafts either.
  }
}
