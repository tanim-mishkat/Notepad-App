import { FolderInput, Trash2 } from 'lucide-react';
import Button from '../ui/Button';

interface Props {
  count: number;
  onMove: () => void;
  onDelete: () => void;
}

/** Takes the tab bar's place while multi-selecting. */
export default function SelectionBar({ count, onMove, onDelete }: Props) {
  return (
    <div className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-bg pb-[env(safe-area-inset-bottom)] md:left-18">
      <div className="mx-auto flex h-14 max-w-[45rem] items-center gap-2 px-4">
        <span className="flex-1 text-sm text-text-2 tabular-nums" aria-live="polite">
          {count} selected
        </span>
        <Button variant="ghost" disabled={!count} onClick={onMove}>
          <FolderInput size={20} aria-hidden />
          Move
        </Button>
        <Button variant="ghost" disabled={!count} onClick={onDelete}>
          <Trash2 size={20} aria-hidden />
          Delete
        </Button>
      </div>
    </div>
  );
}
