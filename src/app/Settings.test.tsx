import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Settings from './Settings';
import { setTheme, useTheme } from './theme';

vi.mock('../platform', () => ({ setSystemBars: vi.fn() }));
vi.mock('../sync/config', () => ({ isSyncConfigured: false }));
const storage = vi.hoisted(() => ({ estimateStorage: vi.fn() }));
vi.mock('../db', () => storage);

const radio = (name: string) => screen.getByRole('radio', { name });

afterEach(() => {
  cleanup();
  setTheme('dark');
});

describe('Settings', () => {
  it('changes the theme from its picker, and remembers it', async () => {
    storage.estimateStorage.mockResolvedValue(null);
    render(<Settings />);
    expect(screen.getByRole('radiogroup', { name: 'Theme' })).toBeDefined();
    expect(radio('Dark').ariaChecked).toBe('true');

    fireEvent.click(radio('Light'));
    expect(radio('Light').ariaChecked).toBe('true');
    expect(radio('Dark').ariaChecked).toBe('false');
    expect(useTheme.getState().theme).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(localStorage.getItem('theme')).toBe('light');

    // From the keyboard too: the arrows choose.
    radio('Light').focus();
    fireEvent.keyDown(radio('Light'), { key: 'ArrowLeft' });
    expect(useTheme.getState().theme).toBe('dark');
    expect(document.documentElement.dataset.theme).toBeUndefined();
    await waitFor(() => expect(storage.estimateStorage).toHaveBeenCalled());
  });

  it('shows storage in the units every other size is in', async () => {
    storage.estimateStorage.mockResolvedValue({ used: 1_999_999, quota: 64_000_000_000 });
    render(<Settings />);
    expect(await screen.findByText('1.9 MB of 64 GB')).toBeDefined();
  });
});
