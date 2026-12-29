import { ChevronDown, ChevronUp, LoaderCircle, Search, X } from 'lucide-react';
import { COLUMN } from '../../ui/column';
import IconButton from '../../ui/IconButton';

interface Props {
  query: string;
  onQuery: (query: string) => void;
  count: number;
  /** Which match is being looked at, from 0; -1 for none. */
  index: number;
  scanning: boolean;
  onNext: () => void;
  onPrevious: () => void;
  onClose: () => void;
}

/** Find in the document: what to look for, where it stands among the matches, and the way on. */
export default function SearchBar({
  query,
  onQuery,
  count,
  index,
  scanning,
  onNext,
  onPrevious,
  onClose,
}: Props) {
  const asked = query.trim() !== '';
  const said = !asked ? '' : count ? `${index + 1} / ${count}` : scanning ? '' : 'No matches';
  return (
    <div role="search" className="shrink-0 border-b border-line">
      <div className={`${COLUMN} flex h-14 items-center gap-1 px-2`}>
        <label className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-xl bg-surface-2 px-3 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-text">
          <Search size={18} className="shrink-0 text-text-3" aria-hidden />
          <input
            aria-label="Find in document"
            value={query}
            autoFocus
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            enterKeyHint="search"
            placeholder="Find"
            className="w-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-text-3"
            onChange={(event) => onQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                (event.shiftKey ? onPrevious : onNext)();
              }
              if (event.key === 'Escape') {
                event.stopPropagation();
                onClose();
              }
            }}
          />
          {scanning && (
            <LoaderCircle
              size={16}
              className="shrink-0 animate-spin text-text-3"
              role="img"
              aria-label="Searching"
            />
          )}
          <span role="status" className="shrink-0 text-sm text-text-2 tabular-nums">
            {said}
          </span>
        </label>
        <IconButton
          icon={ChevronUp}
          label="Previous match"
          aria-disabled={!count || undefined}
          className="aria-disabled:opacity-40"
          onClick={onPrevious}
        />
        <IconButton
          icon={ChevronDown}
          label="Next match"
          aria-disabled={!count || undefined}
          className="aria-disabled:opacity-40"
          onClick={onNext}
        />
        <IconButton icon={X} label="Close search" onClick={onClose} />
      </div>
    </div>
  );
}
