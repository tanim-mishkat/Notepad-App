import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Engine from './engine';
import { ImageError, type Edits, type Output } from './engine';
import { ESTIMATE_DELAY_MS, useEstimate } from './useEstimate';

const engine = vi.hoisted(() => ({ processImage: vi.fn() }));
vi.mock('./engine', async (original) => ({ ...(await original<typeof Engine>()), ...engine }));

const JPEG: Output = { format: 'jpeg', quality: 0.8 };
const made = (blob: Blob) => ({ blob, width: 1, height: 1, scaled: false });

interface Props {
  blob: Blob;
  edits: Edits;
  output: Output | null;
  active: boolean;
}
const start = (props: Props) =>
  renderHook((now: Props) => useEstimate(now.blob, now.edits, now.output, now.active), {
    initialProps: props,
  });

beforeEach(() => {
  vi.clearAllMocks();
  // The result is the picture it was made from, so each can be told from the other.
  engine.processImage.mockImplementation(async (blob: Blob) => made(blob));
});

afterEach(cleanup);

describe('useEstimate', () => {
  it('never hands out the result of another picture, shown or saved', async () => {
    const first = new Blob(['first']);
    const second = new Blob(['second']);
    const props = { blob: first, edits: {}, output: JPEG, active: true };
    const { result, rerender } = start(props);
    await waitFor(() => expect(result.current.estimate.status).toBe('done'));
    expect((await result.current.ready()).blob).toBe(first);

    // The same edits and options, of other bytes.
    rerender({ ...props, blob: second });
    expect(result.current.estimate.status).toBe('busy');
    expect(result.current.held).toBeUndefined();
    expect((await result.current.ready()).blob).toBe(second);
    await waitFor(() => expect(result.current.estimate.status).toBe('done'));
    expect(engine.processImage).toHaveBeenCalledTimes(2);
  });

  it('holds the last result while the next is made, but not across edits', async () => {
    const blob = new Blob(['picture']);
    const props = { blob, edits: {}, output: JPEG, active: true };
    const { result, rerender } = start(props);
    await waitFor(() => expect(result.current.estimate.status).toBe('done'));

    rerender({ ...props, output: { format: 'webp', maxBytes: 1000 } });
    expect(result.current.estimate.status).toBe('busy');
    expect(result.current.held).toMatchObject({ output: JPEG });

    rerender({ ...props, edits: { rotate: 90 } });
    expect(result.current.held).toBeUndefined();
  });

  it('refuses to save while what is chosen has no run of its own', async () => {
    const blob = new Blob(['picture']);
    const props = { blob, edits: {}, output: JPEG, active: true };
    const { result, rerender } = start(props);
    await waitFor(() => expect(result.current.estimate.status).toBe('done'));

    rerender({ ...props, active: false });
    expect(result.current.estimate.status).toBe('idle');
    await expect(result.current.ready()).rejects.toThrow('Nothing to save');
    rerender({ ...props, output: null, active: true });
    await expect(result.current.ready()).rejects.toThrow('Nothing to save');
  });

  it('forgets a failure once it is closed, and tries again', async () => {
    engine.processImage.mockRejectedValueOnce(new ImageError('unreadable'));
    const props = { blob: new Blob(['picture']), edits: {}, output: JPEG, active: true };
    const { result, rerender } = start(props);
    await waitFor(() => expect(result.current.estimate.status).toBe('failed'));

    rerender({ ...props, active: false });
    await act(async () => rerender({ ...props, active: true }));
    await waitFor(() => expect(result.current.estimate.status).toBe('done'));
    expect(engine.processImage).toHaveBeenCalledTimes(2);

    // A result is kept: closing and opening again does not make it again.
    rerender({ ...props, active: false });
    rerender({ ...props, active: true });
    expect(result.current.estimate.status).toBe('done');
    expect(engine.processImage).toHaveBeenCalledTimes(2);
  });

  it('shows a result it still has without making it again, ready at once', async () => {
    const WEBP: Output = { format: 'webp', quality: 0.8 };
    engine.processImage.mockImplementation(async (blob: Blob, _edits, output: Output) => ({
      ...made(blob),
      quality: output.format === 'jpeg' ? 1 : 2,
    }));
    const props = { blob: new Blob(['picture']), edits: {}, output: JPEG, active: true };
    const { result, rerender } = start(props);
    await waitFor(() => expect(result.current.estimate.status).toBe('done'));

    // Another format, and back before it was made.
    rerender({ ...props, output: WEBP });
    expect(result.current.estimate.status).toBe('busy');
    rerender(props);
    expect(result.current.estimate.status).toBe('done');
    // What is shown is what is handed over: no wait that would use up a tap.
    let ready: unknown;
    void result.current.ready().then((value) => (ready = value));
    await Promise.resolve();
    expect(ready).toMatchObject({ quality: 1 });

    await new Promise((resolve) => setTimeout(resolve, ESTIMATE_DELAY_MS + 50));
    expect(engine.processImage).toHaveBeenCalledTimes(1);
    expect(result.current.estimate.status).toBe('done');
  });

  it('shows a choice that failed as being tried again when it is chosen again', async () => {
    const WEBP: Output = { format: 'webp', quality: 0.8 };
    engine.processImage.mockRejectedValueOnce(new ImageError('too-large'));
    const props = { blob: new Blob(['picture']), edits: {}, output: JPEG, active: true };
    const { result, rerender } = start(props);
    await waitFor(() => expect(result.current.estimate.status).toBe('failed'));

    rerender({ ...props, output: WEBP });
    expect(result.current.estimate.status).toBe('busy');
    // Back before the other was made: the old failure is not what is known now.
    rerender(props);
    expect(result.current.estimate.status).toBe('busy');
    await waitFor(() => expect(result.current.estimate.status).toBe('done'));
    expect(engine.processImage).toHaveBeenCalledTimes(2);
  });
});
