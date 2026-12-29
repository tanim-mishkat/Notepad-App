import { ArrowRight, LoaderCircle } from 'lucide-react';
import { formatBytes } from '../app/format';

/** Read as "to" between two values. */
export const Arrow = () => (
  <>
    <ArrowRight size={16} className="shrink-0 text-text-3" aria-hidden />
    <span className="sr-only">to</span>
  </>
);

interface Props {
  from: number;
  /** The size of the result; the last one stays, dimmed, while the next is made. */
  to?: number;
  busy: boolean;
}

/** "4.8 MB → 1.2 MB", with the result as it really came out. */
export default function SizeChange({ from, to, busy }: Props) {
  return (
    <p className="flex items-center gap-2 font-semibold tabular-nums">
      <span className="font-normal text-text-2">{formatBytes(from)}</span>
      <Arrow />
      {to !== undefined ? (
        <span className={`transition-opacity ${busy ? 'opacity-40' : ''}`}>{formatBytes(to)}</span>
      ) : (
        !busy && <span className="text-text-3">–</span>
      )}
      {busy && (
        <LoaderCircle
          size={16}
          className="animate-spin text-text-3"
          role="img"
          aria-label="Working"
        />
      )}
    </p>
  );
}
