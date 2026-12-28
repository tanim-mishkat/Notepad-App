import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useSyncStatus } from '../sync/status';
import Settings from './Settings';
import SyncButton from './SyncButton';
import { startSyncAfterPaint } from './syncControl';

const chunk = vi.hoisted(() => ({ missing: true }));
const sync = vi.hoisted(() => ({ startSync: vi.fn(), syncNow: vi.fn() }));
vi.mock('../sync', () => {
  if (chunk.missing) throw new Error('Failed to fetch dynamically imported module');
  return sync;
});
vi.mock('../sync/config', () => ({ isSyncConfigured: true }));

afterEach(cleanup);

it('shows one neutral row when sync cannot load, and retries the load', async () => {
  render(
    <>
      <SyncButton />
      <Settings />
    </>,
  );
  startSyncAfterPaint();
  expect(await screen.findByText('Sync could not start.')).toBeDefined();
  expect(useSyncStatus.getState().state).toBe('starting');
  expect(screen.queryByRole('button', { name: /sync|sign/i })).toBeNull();

  chunk.missing = false;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(sync.startSync).toHaveBeenCalledOnce());
  expect(screen.queryByText('Sync could not start.')).toBeNull();
});
