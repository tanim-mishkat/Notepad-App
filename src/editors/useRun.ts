import { useEffect, useRef, useState } from 'react';
import { navigate } from 'wouter/use-browser-location';
import { itemHref } from '../files/actions';
import { toast } from '../ui/toast';
import type { RunPhase, RunProgress, RunResult } from './run';

interface Options {
  /** Whether the sheet is in view. */
  open: boolean;
  onClose: () => void;
  /** After a run, whatever came of it. */
  onDone?: () => void;
  /** What to say of a run that saved everything; "3 saved" by default. */
  saved?: (result: RunResult) => void;
}

const sayAll = ({ saved }: RunResult) =>
  toast(saved.length === 1 ? 'Saved' : `${saved.length} saved`);

/** For `saved`: one file saved alone can be opened from where it is told. */
export const sayOpen = ({ saved }: RunResult) =>
  saved.length === 1
    ? toast('Saved', {
        label: 'Open',
        run: () => navigate(itemHref(saved[0]!), { state: { inApp: true } }),
      })
    : toast(`${saved.length} saved`);

/**
 * One run of a sheet that makes several files: its progress, its end, and what is told
 * of it. Putting the sheet away or leaving stops the run; what is saved stays.
 */
export function useRun({ open, onClose, onDone, saved = sayAll }: Options) {
  const [phase, setPhase] = useState<RunPhase>({ name: 'setup' });
  const abort = useRef<AbortController>(undefined);
  const mounted = useRef(false);
  const shown = useRef(open);
  // What a stopped run left to tell is told once: opening again starts over.
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open && phase.name === 'done' && phase.result.cancelled) setPhase({ name: 'setup' });
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // Leaving ends the run; what is saved stays.
      abort.current?.abort();
    };
  }, []);

  // A sheet that is put away is not left working out of sight.
  useEffect(() => {
    shown.current = open;
    if (!open) abort.current?.abort();
  }, [open]);

  const running = phase.name === 'running';

  async function start(
    total: number,
    run: (onProgress: (progress: RunProgress) => void, signal: AbortSignal) => Promise<RunResult>,
  ) {
    if (running) return;
    const controller = new AbortController();
    abort.current = controller;
    setPhase({ name: 'running', progress: { done: 0, total, current: '' } });
    const result = await run(
      (progress) => mounted.current && setPhase({ name: 'running', progress }),
      controller.signal,
    );
    const count = result.saved.length;
    if (result.cancelled) {
      // Stopped: the selection is still wanted. What had failed is still told, here if the
      // sheet is in view.
      const told = mounted.current && shown.current && result.failed.length > 0;
      if (told) return setPhase({ name: 'done', result });
      if (count) toast(`${count} of ${result.total} saved`);
      if (!mounted.current) return;
      setPhase({ name: 'setup' });
      if (shown.current) onClose();
      return;
    }
    if (!mounted.current) return void (count && saved(result));
    onDone?.();
    if (result.failed.length) return setPhase({ name: 'done', result });
    setPhase({ name: 'setup' });
    onClose();
    saved(result);
  }

  return { phase, running, start, cancel: () => abort.current?.abort() };
}
