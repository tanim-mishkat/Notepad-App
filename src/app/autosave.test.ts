import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveAllDrafts, resolveDraft } from '../db';
import { Autosaver, flushOpenEditor, useTextAutosave } from './autosave';

// Draft resolution has its own tests against the real database.
vi.mock('../db', async (original) => ({
  ...(await original<typeof import('../db')>()),
  resolveDraft: vi.fn(async () => {}),
  resolveAllDrafts: vi.fn(async () => 0),
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  localStorage.clear();
});
afterEach(() => vi.useRealTimers());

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
    const hook = renderHook(
      ({ stored }: { stored: string }) => useTextAutosave({ id: 'n1', stored, save, onError }),
      { initialProps: { stored } },
    );
    return { ...hook, save, onError };
  };
  const failing = () =>
    vi.fn<Save>(async () => {
      throw new Error('disk full');
    });
  const draft = () => JSON.parse(localStorage.getItem('draft:n1') ?? 'null') as { text: string };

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

  it('keeps a draft when saving fails and restores it on the next open', async () => {
    const first = setup('', failing());
    act(() => first.result.current[1]('unsaved words'));
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(first.onError).toHaveBeenCalledTimes(1);
    expect(draft().text).toBe('unsaved words');
    first.unmount();
    await act(() => vi.advanceTimersByTimeAsync(0));

    const second = setup('');
    expect(second.result.current[0]).toBe('unsaved words');
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(second.save).toHaveBeenCalledWith('unsaved words', '');
    expect(localStorage.getItem('draft:n1')).toBeNull();
  });

  it('hands a failed last save to draft recovery when the editor closes', async () => {
    const { result, unmount } = setup('', failing());
    act(() => result.current[1]('unsaved words'));
    unmount();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(resolveAllDrafts).toHaveBeenCalled();
  });

  it('shows the stored text, not a stale draft, when the note changed meanwhile', async () => {
    const first = setup('base', failing());
    act(() => first.result.current[1]('base mine'));
    await act(() => vi.advanceTimersByTimeAsync(400));
    first.unmount();
    await act(() => vi.advanceTimersByTimeAsync(0));

    const second = setup('base theirs');
    expect(second.result.current[0]).toBe('base theirs');
    expect(resolveDraft).toHaveBeenCalledWith('n1');
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(second.save).not.toHaveBeenCalled();
  });

  it('applies a draft whose in-flight write landed before the page died', async () => {
    const { save, calls } = manualSave();
    const first = setup('t0', save as never);
    act(() => first.result.current[1]('t1'));
    await act(() => vi.advanceTimersByTimeAsync(400));
    act(() => first.result.current[1]('t2'));
    act(() => window.dispatchEvent(new Event('pagehide')));
    expect(calls.map((call) => call.value)).toEqual(['t1']);
    first.unmount();

    const second = setup('t1');
    expect(second.result.current[0]).toBe('t2');
  });

  it('turns the text into a new note when the note was deleted elsewhere', async () => {
    const gone = vi.fn<Save>(async () => {
      throw new Error('Item not found');
    });
    const { result, onError } = setup('', gone);
    act(() => result.current[1]('late text'));
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(draft().text).toBe('late text');
    expect(resolveDraft).toHaveBeenCalledWith('n1');
    expect(onError).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(20000));
    expect(gone).toHaveBeenCalledTimes(1);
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
    expect(localStorage.getItem('draft:n1')).toBeNull();
  });
});
