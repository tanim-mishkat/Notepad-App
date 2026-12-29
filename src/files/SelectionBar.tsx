import { FileStack, FolderInput, Image, Trash2 } from 'lucide-react';
import Button from '../ui/Button';

interface Props {
  count: number;
  /** How many of them are images; with any, they can be converted together. */
  images: number;
  /** How many are PDFs; two or more, with no image among them, can be merged. */
  pdfs: number;
  onConvert: () => void;
  onMerge: () => void;
  onMove: () => void;
  onDelete: () => void;
}

/** Takes the tab bar's place while multi-selecting. The count is in the top bar. */
export default function SelectionBar({
  count,
  images,
  pdfs,
  onConvert,
  onMerge,
  onMove,
  onDelete,
}: Props) {
  return (
    <div className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-bg pb-[env(safe-area-inset-bottom)] md:left-18">
      <div className="mx-auto flex h-14 max-w-[45rem] items-center gap-2 px-4">
        <span className="sr-only" aria-live="polite">
          {count} selected
        </span>
        {images > 0 && (
          <Button variant="ghost" className="px-3" onClick={onConvert}>
            <span data-kind="image" className="text-accent">
              <Image size={20} aria-hidden />
            </span>
            Convert
          </Button>
        )}
        {images === 0 && pdfs > 1 && (
          <Button variant="ghost" className="px-3" onClick={onMerge}>
            <span data-kind="pdf" className="text-accent">
              <FileStack size={20} aria-hidden />
            </span>
            Merge
          </Button>
        )}
        <Button variant="ghost" className="ml-auto px-3" disabled={!count} onClick={onMove}>
          <FolderInput size={20} aria-hidden />
          Move
        </Button>
        <Button variant="ghost" className="px-3" disabled={!count} onClick={onDelete}>
          <Trash2 size={20} aria-hidden />
          Delete
        </Button>
      </div>
    </div>
  );
}
