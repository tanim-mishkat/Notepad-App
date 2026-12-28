import { RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { estimateStorage } from '../db';
import { isSyncConfigured } from '../sync/config';
import TopBar from '../ui/TopBar';
import { formatBytes } from './format';
import { applyUpdate, useUpdate } from './serviceWorker';
import SettingsRow from './SettingsRow';
import SyncSection from './SyncSection';
import { setTheme, THEMES, useTheme } from './theme';

const THEME_LABELS = { dark: 'Dark', light: 'Light', system: 'System' };

export default function Settings() {
  const theme = useTheme((state) => state.theme);
  const waiting = useUpdate((state) => state.waiting);
  const [storage, setStorage] = useState<{ used: number; quota: number } | null>(null);

  useEffect(() => {
    void estimateStorage().then(setStorage);
  }, []);

  return (
    <>
      <TopBar title="Settings" />
      {isSyncConfigured && <SyncSection />}
      <fieldset className="px-4 py-2">
        <legend className="pb-2 text-sm font-medium text-text-2">Theme</legend>
        <div className="flex gap-1 rounded-xl bg-surface-2 p-1">
          {THEMES.map((value) => (
            <label key={value} className="flex-1 cursor-pointer">
              <input
                type="radio"
                name="theme"
                className="peer sr-only"
                checked={theme === value}
                onChange={() => setTheme(value)}
              />
              <span className="flex min-h-11 items-center justify-center rounded-lg text-sm font-medium text-text-2 transition peer-checked:bg-inverse peer-checked:text-inverse-text peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent">
                {THEME_LABELS[value]}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <ul className="mt-6 border-t border-line">
        {storage && (
          <li className="flex min-h-14 items-center justify-between gap-4 border-b border-line px-4">
            <span>Storage</span>
            <span className="text-sm text-text-3 tabular-nums">
              {formatBytes(storage.used)} of {formatBytes(storage.quota)}
            </span>
          </li>
        )}
        {waiting && <SettingsRow label="Update" icon={RefreshCw} onClick={applyUpdate} />}
      </ul>
    </>
  );
}
