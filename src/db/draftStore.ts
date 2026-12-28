// Unsaved note text, kept in localStorage because it must survive a page that dies
// before IndexedDB commits. `bases` identify the stored text the draft was typed against.
export interface Draft {
  text: string;
  bases: string[];
}

const PREFIX = 'draft:';

function fingerprint(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i++) hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
  return `${text.length}:${hash}`;
}

/** The stored JSON, to detect a draft that changed while it was being resolved. */
export function rawDraft(id: string): string | null {
  try {
    return localStorage.getItem(PREFIX + id);
  } catch {
    return null;
  }
}

export function parseDraft(raw: string | null): Draft | null {
  try {
    const draft = raw ? (JSON.parse(raw) as Draft) : null;
    return draft && typeof draft.text === 'string' && Array.isArray(draft.bases) ? draft : null;
  } catch {
    return null;
  }
}

export const readDraft = (id: string) => parseDraft(rawDraft(id));

/** True when the draft was typed against `stored`, so it can simply be applied. */
export const draftFits = (draft: Draft, stored: string) =>
  draft.bases.includes(fingerprint(stored));

export function writeDraft(id: string, text: string, bases: (string | undefined)[]) {
  const known = bases.filter((base) => base !== undefined).map(fingerprint);
  try {
    localStorage.setItem(PREFIX + id, JSON.stringify({ text, bases: known }));
  } catch {
    // Storage full or blocked: the in-memory retry is all that is left.
  }
}

export function clearDrafts(ids: string[]) {
  try {
    for (const id of ids) localStorage.removeItem(PREFIX + id);
  } catch {
    // Nothing to clear.
  }
}

export const clearDraft = (id: string) => clearDrafts([id]);

export function draftIds(): string[] {
  try {
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(PREFIX))
      .map((key) => key.slice(PREFIX.length));
  } catch {
    return [];
  }
}
