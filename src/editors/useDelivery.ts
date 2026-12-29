import { useEffect, useRef, useState } from 'react';
import { navigate } from 'wouter/use-browser-location';
import type { Item } from '../db';
import { deliver, itemHref } from '../files/actions';
import { errorMessage } from '../files/errors';
import { toast } from '../ui/toast';

export type Task = 'save' | 'export' | 'share';

const FAILED: Record<Task, string> = {
  save: 'Could not save. Try again.',
  export: 'Could not export. Try again.',
  share: 'Could not share. Use Export instead.',
};

interface Options<T> {
  /** Whether the sheet is in view. */
  open: boolean;
  /** The result is still being made. */
  busy: boolean;
  /** What is chosen now, made or being made. */
  ready: () => Promise<T>;
  fileOf: (made: T) => { blob: Blob; name: string };
  /** Writes the result as a new item; the original is never written to. */
  keep: (made: T) => Promise<Item>;
  onDelivered?: () => void;
  onClose: () => void;
}

/** Save, Export and Share of a tool's result, one at a time, with what went wrong in words. */
export function useDelivery<T>({
  open,
  busy,
  ready,
  fileOf,
  keep,
  onDelivered,
  onClose,
}: Options<T>) {
  const [task, setTask] = useState<Task>();
  const [problem, setProblem] = useState('');
  // Whether the sheet is still there to act on once a save has been written.
  const shown = useRef(false);
  useEffect(() => {
    shown.current = open;
    return () => {
      shown.current = false;
    };
  }, [open]);

  function report(kind: Task, error: unknown) {
    // A result that failed is already shown in its own words; an aborted one was replaced.
    if (/^(Image|Pdf|Abort)Error$/.test((error as Error).name)) return;
    setProblem(errorMessage(error, FAILED[kind]));
  }

  async function run(kind: Task, out: (made: T) => unknown) {
    if (task) return;
    setTask(kind);
    setProblem('');
    try {
      // The choices are held still meanwhile, so this is the result that was asked for.
      await out(await ready());
    } catch (error) {
      report(kind, error);
    } finally {
      setTask(undefined);
    }
  }

  const save = () =>
    run('save', async (made) => {
      const created = await keep(made);
      toast('Saved');
      onDelivered?.();
      // Whoever left meanwhile stays where they went.
      if (!shown.current) return;
      onClose();
      // The result takes the place of the screen it was made on; Back still leads out of it.
      navigate(itemHref(created), { replace: true, state: history.state });
    });

  const send = (mode: 'save' | 'share') => () => {
    // Sharing needs the tap itself, which a wait for the result would use up.
    if (busy) return;
    const kind = mode === 'save' ? 'export' : 'share';
    void run(kind, (made) => {
      const { blob, name } = fileOf(made);
      const sent = deliver(blob, name, mode).then((done) => {
        if (!done) return;
        onDelivered?.();
        onClose();
      });
      // A share sheet that never answers does not hold this one.
      return mode === 'save' ? sent : void sent.catch((error) => report(kind, error));
    });
  };

  return { task, problem, clearProblem: () => setProblem(''), save, send };
}
