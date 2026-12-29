import { useRef, useState } from 'react';
import type { Item } from '../../db';
import Button from '../../ui/Button';
import ErrorText from '../../ui/ErrorText';
import Segmented from '../../ui/Segmented';
import Sheet from '../../ui/Sheet';
import { useMade } from '../../ui/useMade';
import SaveRow from '../SaveRow';
import SizeChange from '../SizeChange';
import { useDelivery } from '../useDelivery';
import { compress } from './engine';
import { savePdfBeside } from './save';
import { COMPRESS, compressedName, LEVEL_NOTES, otherLevel, type Level } from './tools';

interface Props {
  open: boolean;
  onClose: () => void;
  item: Item;
  blob: Blob;
  /** Told of a write the engine turned down. */
  onRefused: (error: unknown) => void;
}

const LEVELS: { value: Level; label: string }[] = [
  { value: 'light', label: 'Light' },
  { value: 'strong', label: 'Strong' },
];
const label = (level: Level) => LEVELS.find(({ value }) => value === level)!.label;

type Compressed = Awaited<ReturnType<typeof compress>>;

/** A smaller copy, with its real size shown before it is kept. */
export default function CompressSheet({ open, onClose, item, blob, onRefused }: Props) {
  const [level, setLevel] = useState<Level>('light');
  // One result a level: going back to compare the two is not a second wait.
  const kept = useRef(new Map<Level, Promise<Compressed>>());
  const { made, held, ready } = useMade<Compressed>(
    blob,
    open ? level : '',
    'pdf',
    (key, signal) => {
      const wanted = key as Level;
      const hit = kept.current.get(wanted);
      if (hit) return hit;
      const run = compress(blob, COMPRESS[wanted], signal);
      kept.current.set(wanted, run);
      run.catch((error: unknown) => {
        kept.current.delete(wanted);
        onRefused(error);
      });
      return run;
    },
  );
  const busy = made.status === 'busy';
  // While the next result is made, the last one stays in view.
  const result = made.status === 'done' ? made.value : busy ? held?.value : undefined;
  const failed = made.status === 'failed' ? made.error : undefined;
  const unchanged = made.status === 'done' && !made.value.changed;

  // Save may be asked for before the size is known. What then comes out no smaller is
  // not kept under a name that says it is: the sheet says so instead, as it does anyway.
  const smaller = async () => {
    const result = await ready();
    if (!result.changed) throw new DOMException('Nothing was made smaller', 'AbortError');
    return result;
  };

  const { task, problem, clearProblem, save, send } = useDelivery<Compressed>({
    open,
    busy,
    ready: smaller,
    fileOf: (wanted) => ({ blob: wanted.blob, name: compressedName(item.name) }),
    keep: (wanted) => savePdfBeside(item, wanted.blob, compressedName(item.name)),
    onClose,
  });

  const pick = (next: Level) => {
    clearProblem();
    setLevel(next);
  };
  const saving = result?.changed ? 100 - Math.ceil((result.blob.size / blob.size) * 100) : 0;

  return (
    <Sheet open={open} onClose={onClose} label="Compress">
      <div className="flex flex-col gap-4 p-2">
        <h2 className="sr-only">Compress</h2>
        <div>
          <Segmented
            label="Level"
            value={level}
            options={LEVELS}
            onChange={pick}
            disabled={!!task}
          />
          <p className="mt-2 min-h-10 text-sm text-text-2">{LEVEL_NOTES[level]}</p>
        </div>

        <div role="status" aria-busy={busy} className="border-t border-line pt-3">
          <div className="flex min-h-12 flex-col justify-center gap-1">
            {failed ? (
              <ErrorText role={undefined}>{failed.message}.</ErrorText>
            ) : unchanged ? (
              <div className="flex items-center justify-between gap-3">
                <p className="text-sm">Already as small as {label(level)} gets.</p>
                <Button variant="secondary" onClick={() => pick(otherLevel(level))}>
                  Try {label(otherLevel(level))}
                </Button>
              </div>
            ) : (
              <>
                <SizeChange
                  from={blob.size}
                  to={result?.changed ? result.blob.size : undefined}
                  busy={busy}
                />
                <p className="min-h-5 text-sm text-text-2 tabular-nums">
                  {made.status === 'done' && saving > 0 && `${saving}% smaller`}
                </p>
              </>
            )}
          </div>
        </div>

        {problem && <ErrorText>{problem}</ErrorText>}
        <SaveRow
          unusable={!!failed || unchanged}
          busy={busy}
          task={task}
          onShare={send('share')}
          onExport={send('save')}
          onSave={save}
        />
      </div>
    </Sheet>
  );
}
