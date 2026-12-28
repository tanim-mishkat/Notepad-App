import { ChevronLeft } from 'lucide-react';
import type { ReactNode } from 'react';
import IconButton from './IconButton';
import { goBack } from './navigation';

interface Props {
  /** A string becomes the screen heading; a node replaces it. */
  title: ReactNode;
  /** Shows a back button; the path is used when there is no history. */
  back?: string;
  leading?: ReactNode;
  actions?: ReactNode;
}

export default function TopBar({ title, back, leading, actions }: Props) {
  return (
    <header className="sticky top-0 z-10 bg-bg pt-[env(safe-area-inset-top)]">
      <div className="flex h-14 items-center gap-1 px-2">
        {back !== undefined && (
          <IconButton icon={ChevronLeft} label="Back" onClick={() => goBack(back)} />
        )}
        {leading}
        <div className="min-w-0 flex-1 px-2">
          {typeof title === 'string' ? (
            <h1 className="truncate text-xl font-semibold">{title}</h1>
          ) : (
            title
          )}
        </div>
        {actions}
      </div>
    </header>
  );
}
