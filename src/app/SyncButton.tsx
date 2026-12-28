import { CloudAlert, CloudCheck, CloudOff, CloudSync } from 'lucide-react';
import { useLocation } from 'wouter';
import { isSyncConfigured } from '../sync/config';
import { useSyncStatus } from '../sync/status';
import IconButton from '../ui/IconButton';

const LOOKS = {
  'signed-out': { icon: CloudOff, label: 'Sync is off' },
  offline: { icon: CloudOff, label: 'Offline, not synced' },
  syncing: { icon: CloudSync, label: 'Syncing' },
  synced: { icon: CloudCheck, label: 'Synced' },
  error: { icon: CloudAlert, label: 'Sync problem' },
};

export default function SyncButton() {
  const state = useSyncStatus((status) => status.state);
  const [, navigate] = useLocation();
  if (!isSyncConfigured || state === 'off' || state === 'starting') return null;

  return (
    <IconButton
      {...LOOKS[state]}
      className={state === 'syncing' ? 'motion-safe:[&>svg]:animate-pulse' : ''}
      onClick={() => navigate('/settings')}
    />
  );
}
