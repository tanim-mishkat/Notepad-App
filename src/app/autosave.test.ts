import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  draftFits,
  draftKey,
  keepRecovered,
  listDrafts,
  resetDrafts,
  resolveAllDrafts,
  writeDraft,
} from '../db';
import { Autosaver, flushOpenEditor, useTextAutosave } from './autosave';

// Draft resolution has its own tests against the real database.
vi.mock('../db', async (original) => ({
  ...(await original<typeof import('../db')>()),
  keepRecovered: vi.fn(async () => {}),
  resolveAllDrafts: vi.fn(async () => 0),
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  localStorage.clear();
});
afterEach(() => {
  // Editors left mounted would keep retrying into the next test.
  cleanup();
  vi.useRealTimers();
});

/** A save whose completion the test controls. */
function manualSave() {
  const calls: { value: string; resolve: () => void; reject: (e: Error) => void }[] = [];
  const save = vi.fn(
    (value: string) =>
      new Promise<void>((resolve, reject) => calls.push({ value, resolve, reject })),
  );
  return { save, calls };
}

describe('Autosaver', () => {
  it('debounces and writes only the newest value', async () => {
    const save = vi.fn(async () => {});
    const saver = new Autosaver<string>({ save });
    saver.set('a');
    await vi.advanceTimersByTimeAsync(300);
    saver.set('ab');
    await vi.advanceTimersByTimeAsync(399);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(save.mock.calls).toEqual([['ab']]);
    expect(saver.dirty).toBe(false);
  });

  it('saves during non-stop typing', async () => {
    const save = vi.fn(async () => {});
    const saver = new Autosaver<string>({ save });
    for (let i = 0; i < 20; i++) {
      saver.set(`text ${i}`);
      await vi.advanceTimersByTimeAsync(300);
    }
    expect(save.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('never runs two writes at once and finishes with the newest', async () => {
    const { save, calls } = manualSave();
    const saver = new Autosaver<string>({ save });
    saver.set('a');
    await vi.advanceTimersByTimeAsync(400);
    saver.set('b');
    await vi.advanceTimersByTimeAsync(2000);
    expect(calls.map((c) => c.value)).toEqual(['a']);
    expect(saver.writing).toBe('a');
    calls[0].resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.map((c) => c.value)).toEqual(['a', 'b']);
  });

  it('keeps the newer value when an older write fails', async () => {
    const { save, calls } = manualSave();
    const onError = vi.fn();
    const saver = new Autosaver<string>({ save, onError });
    saver.set('old');
    await vi.advanceTimersByTimeAsync(400);
    saver.set('new');
    calls[0].reject(new Error('disk full'));
    await vi.advanceTimersByTimeAsync(0);
    expect(saver.unsaved).toBe('new');
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls.at(-1)?.value).toBe('new');
  });

  it('retries a failed write and reports only the first failure in a row', async () => {
    let fail = true;
    const save = vi.fn(async () => {
      if (fail) throw new Error('disk full');
    });
    const onError = vi.fn();
    const onSaved = vi.fn();
    const saver = new Autosaver<string>({ save, onError, onSaved });
    saver.set('a');
    await vi.advanceTimersByTimeAsync(400);
    await vi.advanceTimersByTimeAsync(5000);
    expect(onError.mock.calls.map((call) => call[1])).toEqual([true, false]);
    expect(saver.unsaved).toBe('a');
    fail = false;
    await vi.advanceTimersByTimeAsync(5000);
    expect(onSaved).toHaveBeenCalledWith('a', true);
    expect(saver.dirty).toBe(false);
  });

  it('drops the value when onError returns false', async () => {
    const save = vi.fn(async () => {
      throw new Error('Item not found');
    });
    const saver = new Autosaver<string>({ save, onError: () => false });
    saver.set('a');
    await vi.advanceTimersByTimeAsync(400);
    expect(saver.dirty).toBe(false);
    await vi.advanceTimersByTimeAsync(10000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('flush writes immediately; stop cancels later retries', async () => {
    const save = vi.fn(async () => {
      throw new Error('disk full');
    });
    const saver = new Autosaver<string>({ save });
    saver.set('a');
    await saver.flush();
    expect(save).toHaveBeenCalledTimes(1);
    saver.stop();
    await vi.advanceTimersByTimeAsync(20000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(saver.unsaved).toBe('a');
  });
});

type Save = (text: string, base: string) => Promise<void>;

describe('useTextAutosave', () => {
  const setup = (stored: string, save = vi.fn<Save>(async () => {})) => {
    const onError = vi.fn();
    const onRescued = vi.fn();
    const hook = renderHook(
      ({ stored }: { stored: string }) =>
        useTextAutosave({ id: 'n1', stored, save, onError, onRescued }),
      { initialProps: { stored } },
    );
    return { ...hook, save, onError, onRescued };
  };
  const failing = () =>
    vi.fn<Save>(async () => {
      throw new Error('disk full');
    });
  const gone = () =>
    vi.fn<Save>(async () => {
      throw new Error('Item not found');
    });
  const drafts = () => listDrafts('n1').map((ref) => ref.draft.text);
  /** A draft left by another editor: a closed tab, or one still open elsewhere. */
  const leftover = (text: string, base: string) =>
    writeDraft(draftKey('n1', 'other'), text, [base], 'copy-other');

  it('saves typed text against the stored text', async () => {
    const { result, save } = setup('');
    act(() => result.current[1]('hello'));
    expect(result.current[0]).toBe('hello');
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(save).toHaveBeenCalledWith('hello', '');
  });

  it('adopts a change made elsewhere when there are no local edits', async () => {
    const { result, rerender, save } = setup('one');
    rerender({ stored: 'two' });
    expect(result.current[0]).toBe('two');
    act(() => result.current[1]('two more'));
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(save).toHaveBeenCalledWith('two more', 'two');
  });

  it('keeps local edits and saves them against the old base on conflict', async () => {
    const { result, rerender, save } = setup('one');
    act(() => result.current[1]('one mine'));
    rerender({ stored: 'one theirs' });
    expect(result.current[0]).toBe('one mine');
    await act(() => vi.advanceTimersByTimeAsync(400));
    // The old base tells the database that "one theirs" is a version it must keep.
    expect(save).toHaveBeenCalledWith('one mine', 'one');
  });

  it('treats the echo of its own save as the new base', async () => {
    const { result, rerender, save } = setup('');
    act(() => result.current[1]('a'));
    await act(() => vi.advanceTimersByTimeAsync(400));
    act(() => result.current[1]('ab'));
    rerender({ stored: 'a' });
    expect(result.current[0]).toBe('ab');
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(save).toHaveBeenLastCalledWith('ab', 'a');
  });

  it('keeps a draft when saving fails and carries on with it at the next open', async () => {
    const first = setup('', failing());
    act(() => first.result.current[1]('unsaved words'));
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(first.onError).toHaveBeenCalledTimes(1);
    expect(drafts()).toEqual(['unsaved words']);
    first.unmount();
    await act(() => vi.advanceTimersByTimeAsync(0));

    const second = setup('');
    expect(second.result.current[0]).toBe('unsaved words');
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(second.save).toHaveBeenCalledWith('unsaved words', '');
    expect(drafts()).toEqual([]);
  });

  it('hands a failed last save to draft recovery when the editor closes', async () => {
    const { result, unmount } = setup('', failing());
    act(() => result.current[1]('unsaved words'));
    unmount();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(resolveAllDrafts).toHaveBeenCalled();
    expect(drafts()).toEqual(['unsaved words']);
  });

  it('shows the stored text, not a stale draft, and leaves that draft to recovery', async () => {
    leftover('base mine', 'base');
    const { result, save } = setup('base theirs');
    expect(result.current[0]).toBe('base theirs');
    expect(resolveAllDrafts).toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(save).not.toHaveBeenCalled();
  });

  it('never clears or overwrites a draft it did not take up', async () => {
    // Recovery could not file this one yet (storage full), so it is still waiting.
    leftover('lost paragraph', 'base');
    const saved = setup('theirs');
    act(() => saved.result.current[1]('theirs!'));
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(saved.save).toHaveBeenCalledWith('theirs!', 'theirs');
    expect(drafts()).toEqual(['lost paragraph']);
    saved.unmount();
    await act(() => vi.advanceTimersByTimeAsync(0));

    const failed = setup('theirs!', failing());
    act(() => failed.result.current[1]('theirs!!'));
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(drafts().sort()).toEqual(['lost paragraph', 'theirs!!']);
  });

  it('leaves the draft of an editor in another tab alone', async () => {
    const { result, save } = setup('one');
    // The other tab closed before its write committed: only its draft has the text.
    leftover('one from the other tab', 'one');
    act(() => result.current[1]('one here'));
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(save).toHaveBeenCalledWith('one here', 'one');
    expect(drafts()).toEqual(['one from the other tab']);
  });

  it('applies a draft whose in-flight write landed before the page died', async () => {
    const { save, calls } = manualSave();
    const first = setup('t0', save as never);
    act(() => first.result.current[1]('t1'));
    await act(() => vi.advanceTimersByTimeAsync(400));
    act(() => first.result.current[1]('t2'));
    act(() => window.dispatchEvent(new Event('pagehide')));
    expect(calls.map((call) => call.value)).toEqual(['t1']);
    const [left] = listDrafts('n1');
    expect(left.draft.text).toBe('t2');
    expect([draftFits(left.draft, 't0'), draftFits(left.draft, 't1')]).toEqual([true, true]);

    // The page is gone: the same draft, with no editor alive that owns it.
    localStorage.clear();
    localStorage.setItem(draftKey('n1', 'dead'), left.raw);
    const second = setup('t1');
    expect(second.result.current[0]).toBe('t2');
  });

  it('keeps the text as a new note when the note was deleted elsewhere', async () => {
    const save = gone();
    const { result, onError, onRescued } = setup('', save);
    act(() => result.current[1]('late text'));
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(keepRecovered).toHaveBeenCalledTimes(1);
    const [copyId, text, , , base] = vi.mocked(keepRecovered).mock.calls[0];
    expect([text, base]).toEqual(['late text', undefined]);
    expect(onRescued).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    expect(drafts()).toEqual([]);

    // Typing on updates the same new note, and the dead one is not tried again.
    act(() => result.current[1]('late text, more'));
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(keepRecovered).toHaveBeenLastCalledWith(
      copyId,
      'late text, more',
      undefined,
      null,
      'late text',
    );
    expect(onRescued).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('says so, keeps a draft and retries when the rescue fails too', async () => {
    vi.mocked(keepRecovered).mockRejectedValueOnce(new Error('disk full'));
    const { result, onError, onRescued } = setup('', gone());
    act(() => result.current[1]('late text'));
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(onRescued).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(drafts()).toEqual(['late text']);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(onRescued).toHaveBeenCalledTimes(1);
    expect(drafts()).toEqual([]);
  });

  it('drops its text when the device was erased after it opened', async () => {
    const save = failing();
    const { result } = setup('', save);
    act(() => result.current[1]('private text'));
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(drafts()).toEqual(['private text']);

    resetDrafts();
    act(() => window.dispatchEvent(new Event('pagehide')));
    await act(() => vi.advanceTimersByTimeAsync(20000));
    expect(save).toHaveBeenCalledTimes(1);
    expect(keepRecovered).not.toHaveBeenCalled();
    expect(drafts()).toEqual([]);
  });

  it('flushes on unmount and exposes open editors for export', async () => {
    const { result, unmount, save } = setup('');
    act(() => result.current[1]('quick'));
    await act(async () => expect(await flushOpenEditor('n1')).toBeUndefined());
    expect(save).toHaveBeenCalledWith('quick', '');
    act(() => result.current[1]('quicker'));
    unmount();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(save).toHaveBeenLastCalledWith('quicker', 'quick');
    expect(drafts()).toEqual([]);
  });
});
