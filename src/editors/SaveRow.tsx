import Button from '../ui/Button';
import type { Task } from './useDelivery';

interface Props {
  /** There is nothing to deliver, and waiting will not change that. */
  unusable: boolean;
  /** The result is still being made: Save waits for it, the others ask to wait. */
  busy: boolean;
  task?: Task;
  onShare: () => void;
  onExport: () => void;
  onSave: () => void;
}

/** The three ways out of a tool: to another app, to the device, or kept here as a new file. */
export default function SaveRow({ unusable, busy, task, onShare, onExport, onSave }: Props) {
  const waiting = 'aria-disabled:opacity-40';
  return (
    <div className="flex gap-2">
      <Button
        variant="secondary"
        disabled={unusable}
        aria-disabled={busy || undefined}
        className={waiting}
        loading={task === 'share'}
        onClick={onShare}
      >
        Share
      </Button>
      <Button
        variant="secondary"
        disabled={unusable}
        aria-disabled={busy || undefined}
        className={waiting}
        loading={task === 'export'}
        onClick={onExport}
      >
        Export
      </Button>
      <Button className="flex-1" disabled={unusable} loading={task === 'save'} onClick={onSave}>
        Save
      </Button>
    </div>
  );
}
