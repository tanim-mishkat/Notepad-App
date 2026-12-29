import type { Kind } from '../db/types';
import Button from '../ui/Button';
import ErrorText from '../ui/ErrorText';
import KindGlyph from '../ui/KindGlyph';
import type { RunProgress, RunResult } from './run';

/** The heading of a run: how many there are, or which one it is on. */
export function RunHeading({ kind, children }: { kind: Kind; children: string }) {
  return (
    // A live region around the heading: the heading keeps its name.
    <div role="status" className="flex items-center gap-3">
      <KindGlyph kind={kind} />
      <h2 className="font-semibold tabular-nums">{children}</h2>
    </div>
  );
}

/** How far a run is, and the file it is on. */
export function RunBar({ progress }: { progress: RunProgress }) {
  return (
    <div className="flex flex-col gap-2 pb-2">
      <div
        role="progressbar"
        aria-label="Progress"
        aria-valuemin={0}
        aria-valuemax={progress.total}
        aria-valuenow={progress.done}
        className="h-1 overflow-hidden rounded-full bg-surface-2"
      >
        <div
          className="h-full rounded-full bg-accent transition-[width]"
          style={{ width: `${(progress.done / progress.total) * 100}%` }}
        />
      </div>
      <p className="truncate text-sm text-text-2">{progress.current}</p>
    </div>
  );
}

/** What a run left: how many were saved, and each that was not, with why. */
export function RunDone({
  kind,
  result: { saved, failed, total },
  onClose,
}: {
  kind: Kind;
  result: RunResult;
  onClose: () => void;
}) {
  return (
    <div className="flex flex-col gap-2 p-2">
      <div className="pb-2">
        <RunHeading kind={kind}>{`${saved.length} of ${total} saved`}</RunHeading>
      </div>
      <ul>
        {failed.map(({ name, message }, index) => (
          <li key={index} className="border-b border-line py-2 last:border-b-0">
            <p className="truncate">{name}</p>
            <ErrorText role={undefined} className="mt-0.5">
              {message}
            </ErrorText>
          </li>
        ))}
      </ul>
      <Button className="self-end" onClick={onClose}>
        Done
      </Button>
    </div>
  );
}
