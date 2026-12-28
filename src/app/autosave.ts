import { useEffect, useRef, useState } from 'react';
import {
  clearDraft,
  draftFits,
  readDraft,
  resolveAllDrafts,
  resolveDraft,
  writeDraft,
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

/** Open editors, so drafts and exports can tell who owns a note's unsaved text. */
const editors = new Map<string, Autosaver<string>>();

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
  void resolveAllDrafts((id) => editors.has(id)).then((waiting) => {
    if (waiting > 0) draftTimer = setTimeout(recoverDrafts, DRAFT_RETRY_MS);
  });
}

interface TextAutosaveOptions {
  id: string;
  /** Text currently in the database. */
  stored: string;
  /** Writes `text`. `base` is the stored text it was typed against. */
  save: (text: string, base: string) => Promise<void>;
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
  const [text, setText] = useState(() => {
    const draft = readDraft(id);
    return draft && draftFits(draft, stored) ? draft.text : stored;
  });
  const latest = useRef(options);
  const base = useRef(stored);
  const saver = useRef<Autosaver<string> | null>(null);
  const draftResolved = useRef(false);

  useEffect(() => {
    latest.current = options;
  });

  useEffect(() => {
    const stash = () => {
      const unsaved = autosaver.unsaved;
      // The write in flight may land before the page dies, so it counts as a base too.
      if (unsaved !== undefined) writeDraft(id, unsaved, [base.current, autosaver.writing]);
    };
    const autosaver = new Autosaver<string>({
      save: (value) => latest.current.save(value, base.current),
      onSaved: (value, idle) => {
        base.current = value;
        if (idle) clearDraft(id);
      },
      onError: (error, first) => {
        stash();
        // Deleted elsewhere while typing: the draft becomes a new note.
        if (isGone(error)) void resolveDraft(id).catch(() => {});
        if (first || isGone(error)) latest.current.onError(error);
        return !isGone(error);
      },
    });
    saver.current = autosaver;
    editors.set(id, autosaver);

    const draft = readDraft(id);
    if (draft && !draftResolved.current) {
      draftResolved.current = true;
      const usable = draftFits(draft, base.current) && draft.text !== base.current;
      if (usable) autosaver.set(draft.text);
      else void resolveDraft(id).catch(() => {});
    }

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
      // Nobody retries a closed editor, so a failed last save is handed to the drafts.
      void autosaver.flush().then(() => {
        if (autosaver.dirty) recoverDrafts();
      });
    };
  }, [id]);

  // Adopt text changed elsewhere, but never over local edits: those go through `save`,
  // which still holds the old base and so keeps both versions.
  useEffect(() => {
    const autosaver = saver.current;
    if (!autosaver || autosaver.dirty || stored === base.current) return;
    base.current = stored;
    setText(stored);
  }, [stored]);

  const change = (next: string) => {
    setText(next);
    saver.current?.set(next);
  };
  return [text, change];
}
