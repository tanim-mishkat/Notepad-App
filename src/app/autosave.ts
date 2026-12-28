import { useEffect, useRef, useState } from 'react';
import {
  draftEpoch,
  draftFits,
  draftKey,
  dropDraft,
  keepRecovered,
  listDrafts,
  removeDraft,
  resolveAllDrafts,
  writeDraft,
  type DraftRef,
} from '../db';

const DEBOUNCE_MS = 400;
const MAX_WAIT_MS = 2000;
const RETRY_MS = 5000;

interface AutosaverOptions<T> {
  save: (value: T) => Promise<void>;
  /** `idle` is true when nothing newer is waiting. */
  onSaved?: (value: T, idle: boolean) => void;
  /** `first` is true for the first failure in a row. Return false to drop the value. */
  onError?: (error: unknown, first: boolean) => boolean | void;
}

/**
 * Debounced saver with one write at a time. It always writes the newest value,
 * and a failed write never replaces a newer one.
 */
export class Autosaver<T> {
  private readonly options: AutosaverOptions<T>;
  private pending: { value: T } | null = null;
  private inFlight: { value: T } | null = null;
  private running: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private dirtySince = 0;
  private failing = false;
  private stopped = false;

  constructor(options: AutosaverOptions<T>) {
    this.options = options;
  }

  get dirty(): boolean {
    return this.pending !== null || this.inFlight !== null;
  }

  /** Newest value not yet confirmed saved. */
  get unsaved(): T | undefined {
    return (this.pending ?? this.inFlight)?.value;
  }

  /** Value being written now, to recognise its echo coming back from the store. */
  get writing(): T | undefined {
    return this.inFlight?.value;
  }

  set(value: T) {
    const now = Date.now();
    if (!this.pending) this.dirtySince = now;
    this.pending = { value };
    this.schedule(Math.min(DEBOUNCE_MS, Math.max(0, this.dirtySince + MAX_WAIT_MS - now)));
  }

  /** Writes now. Resolves once nothing is left to write, or a write failed. */
  flush(): Promise<void> {
    clearTimeout(this.timer);
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /** No more timers. A flush already started still finishes. */
  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private schedule(ms: number) {
    clearTimeout(this.timer);
    if (!this.stopped) this.timer = setTimeout(() => void this.flush(), ms);
  }

  private async run() {
    while (this.pending) {
      const job = this.pending;
      this.pending = null;
      this.inFlight = job;
      try {
        await this.options.save(job.value);
      } catch (error) {
        this.inFlight = null;
        this.pending ??= job;
        this.dirtySince = Date.now();
        const first = !this.failing;
        this.failing = true;
        if (this.options.onError?.(error, first) === false) this.pending = null;
        else this.schedule(RETRY_MS);
        return;
      }
      this.inFlight = null;
      this.failing = false;
      this.options.onSaved?.(job.value, this.pending === null);
    }
  }
}

const DRAFT_RETRY_MS = 15000;

/** Open editors by note, so an export can save the text on screen first. */
const editors = new Map<string, Autosaver<string>>();
/** Draft slots an open editor owns or has taken up; recovery leaves them alone. */
const held = new Set<string>();

/** Saves an open editor's text now. Returns the text if it still could not be saved. */
export async function flushOpenEditor(id: string): Promise<string | undefined> {
  const editor = editors.get(id);
  await editor?.flush();
  return editor?.unsaved;
}

let draftTimer: ReturnType<typeof setTimeout> | undefined;

/** Puts back text left by a crash, reload or failed save; retries while any is waiting. */
export function recoverDrafts() {
  clearTimeout(draftTimer);
  void resolveAllDrafts((ref) => held.has(ref.key)).then((waiting) => {
    if (waiting > 0) draftTimer = setTimeout(recoverDrafts, DRAFT_RETRY_MS);
  });
}

/** A leftover draft that continues from `stored`, so the editor can carry on with it. */
const claimDraft = (id: string, stored: string): DraftRef | undefined =>
  listDrafts(id).find(
    ({ key, draft }) => !held.has(key) && draft.text !== stored && draftFits(draft, stored),
  );

interface TextAutosaveOptions {
  id: string;
  /** Text currently in the database. */
  stored: string;
  /** Writes `text`. `base` is the stored text it was typed against. */
  save: (text: string, base: string) => Promise<void>;
  /** The note was deleted elsewhere; the text was saved as a new note instead. */
  onRescued: () => void;
  onError: (error: unknown) => void;
}

const isGone = (error: unknown) => error instanceof Error && error.message === 'Item not found';

/**
 * Editable text that saves itself. Mount one per item (`key={id}`).
 * Text changed elsewhere is adopted only when there are no local edits; otherwise
 * `save` receives the old `base` and must keep both versions.
 */
export function useTextAutosave(options: TextAutosaveOptions): [string, (text: string) => void] {
  const { id, stored } = options;
  // One identity per mounted editor: its own draft slot and its own recovery note,
  // so it never overwrites or clears text that only another editor holds.
  const [me] = useState(() => ({
    key: draftKey(id, crypto.randomUUID()),
    copyId: crypto.randomUUID(),
    epoch: draftEpoch(),
    claimed: claimDraft(id, stored),
  }));
  const [text, setText] = useState(me.claimed?.draft.text ?? stored);
  const latest = useRef(options);
  const base = useRef(stored);
  const shown = useRef(text);
  const saver = useRef<Autosaver<string> | null>(null);

  useEffect(() => {
    latest.current = options;
  });

  useEffect(() => {
    let claimed = me.claimed;
    let gone = false;
    let rescued: string | undefined;
    // The device was erased after this editor opened: its text must not come back.
    const erased = () => draftEpoch() !== me.epoch;
    const release = () => {
      if (!claimed) return;
      dropDraft(claimed);
      held.delete(claimed.key);
      claimed = undefined;
    };
    const stash = () => {
      const unsaved = autosaver.unsaved;
      if (unsaved === undefined || erased()) return;
      // The write in flight may land before the page dies, so it counts as a base too.
      // Once this slot holds the text, the draft it continues from is no longer needed.
      if (writeDraft(me.key, unsaved, [base.current, autosaver.writing], me.copyId)) release();
    };
    const autosaver = new Autosaver<string>({
      save: async (value) => {
        if (erased()) return;
        if (!gone) {
          try {
            return await latest.current.save(value, base.current);
          } catch (error) {
            if (!isGone(error)) throw error;
            if (erased()) return;
            gone = true;
          }
        }
        // Deleted elsewhere while typing: the text lives on as a new note.
        await keepRecovered(me.copyId, value, undefined, null, rescued);
        if (rescued === undefined) latest.current.onRescued();
        rescued = value;
      },
      onSaved: (value, idle) => {
        base.current = value;
        if (!idle) return;
        removeDraft(me.key);
        release();
      },
      onError: (error, first) => {
        if (erased()) return false;
        stash();
        if (first) latest.current.onError(error);
      },
    });
    saver.current = autosaver;
    editors.set(id, autosaver);
    held.add(me.key);
    if (claimed) held.add(claimed.key);
    // A draft taken up at mount is on screen but not saved yet.
    if (shown.current !== base.current) autosaver.set(shown.current);
    // Other leftovers of this note cannot be continued here; recovery files them.
    if (listDrafts(id).some((ref) => !held.has(ref.key))) recoverDrafts();

    // The write may not finish before the page dies, so stash synchronously first.
    const hide = () => {
      stash();
      void autosaver.flush();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') hide();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', hide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', hide);
      stash();
      autosaver.stop();
      if (editors.get(id) === autosaver) editors.delete(id);
      void autosaver.flush().then(() => {
        // Nobody retries a closed editor: what it could not save is left to recovery.
        held.delete(me.key);
        if (claimed) held.delete(claimed.key);
        if (autosaver.dirty) recoverDrafts();
      });
    };
  }, [id, me]);

  // Adopt text changed elsewhere, but never over local edits: those go through `save`,
  // which still holds the old base and so keeps both versions.
  useEffect(() => {
    const autosaver = saver.current;
    if (!autosaver || autosaver.dirty || stored === base.current) return;
    base.current = stored;
    shown.current = stored;
    setText(stored);
  }, [stored]);

  const change = (next: string) => {
    setText(next);
    shown.current = next;
    saver.current?.set(next);
  };
  return [text, change];
}
