import { RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { estimateStorage } from '../db';
import { isSyncConfigured } from '../sync/config';
import Segmented from '../ui/Segmented';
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
      <section className="px-4 py-2">
        <h2 className="pb-2 text-sm font-medium text-text-2">Theme</h2>
        <Segmented
          label="Theme"
          value={theme}
          options={THEMES.map((value) => ({ value, label: THEME_LABELS[value] }))}
          onChange={setTheme}
        />
      </section>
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
