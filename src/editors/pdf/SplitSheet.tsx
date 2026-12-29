import { useState } from 'react';
import { navigate } from 'wouter/use-browser-location';
import type { Item } from '../../db';
import { itemHref } from '../../files/actions';
import Button from '../../ui/Button';
import Segmented, { type Option } from '../../ui/Segmented';
import Sheet from '../../ui/Sheet';
import { toast } from '../../ui/toast';
import NumberField from '../image/NumberField';
import { runCount, type RunResult } from '../run';
import { RunBar, RunDone, RunHeading } from '../RunProgress';
import { useRun } from '../useRun';
import { assemble } from './engine';
import { runMany } from './many';
import { splitParts, toAssemble, type Slot } from './organise';
import { savePdfBeside } from './save';
import { extractName, partName } from './tools';

interface Props {
  open: boolean;
  onClose: () => void;
  item: Item;
  /** The pages as they are arranged now: that is what is split. */
  pages: Slot[];
  /** Positions of the selected pages, in order. */
  selected: number[];
  blobOf: (source: number) => Blob;
  /** Told of a write the engine turned down. */
  onRefused: (error: unknown) => void;
}

type Mode = 'selected' | 'each' | 'every';

const plural = (count: number, one: string) => `${count} ${count === 1 ? one : `${one}s`}`;

const sayOpen = ({ saved }: RunResult) =>
  saved.length === 1
    ? toast('Saved', {
        label: 'Open',
        run: () => navigate(itemHref(saved[0]!), { state: { inApp: true } }),
      })
    : toast(`${saved.length} saved`);

/** Pages out as new files: the selection as one, or the whole in equal parts. */
export default function SplitSheet({
  open,
  onClose,
  item,
  pages,
  selected,
  blobOf,
  onRefused,
}: Props) {
  const [picked, setPicked] = useState<Mode>('selected');
  const [size, setSize] = useState('2');
  const { phase, running, start, cancel } = useRun({ open, onClose, saved: sayOpen });

  const modes: Option<Mode>[] = [
    ...(selected.length
      ? [{ value: 'selected' as const, label: `Selected ${selected.length}` }]
      : []),
    ...(pages.length > 1
      ? [
          { value: 'each' as const, label: 'Each page' },
          { value: 'every' as const, label: 'Every…' },
        ]
      : []),
  ];
  const mode = modes.some(({ value }) => value === picked) ? picked : (modes[0]?.value ?? 'each');
  const parts: number[][] =
    mode === 'selected'
      ? [selected]
      : splitParts(
          pages.length,
          mode === 'each' ? { type: 'each' } : { type: 'every', size: Number(size) },
        ).map(([first, last]) => Array.from({ length: last - first + 1 }, (_, i) => first + i));
  const count = mode === 'selected' ? selected.length : pages.length;
  // A split into one part is the file itself.
  const pointless = mode !== 'selected' && parts.length < 2;

  const run = () =>
    start(parts.length, (onProgress, signal) =>
      runMany(
        parts.map((positions) => ({
          name:
            mode === 'selected'
              ? extractName(item.name, positions)
              : partName(item.name, positions[0]!, positions.at(-1)!),
          make: (stop) => {
            const wanted = toAssemble(positions.map((at) => pages[at]!));
            return assemble(wanted.sources.map(blobOf), wanted.pages, stop).catch(
              (error: unknown) => {
                onRefused(error);
                throw error;
              },
            );
          },
        })),
        (name, blob) => savePdfBeside(item, blob, name),
        onProgress,
        signal,
      ),
    );

  if (phase.name === 'done') {
    return (
      <Sheet open={open} onClose={onClose} label="Split">
        <RunDone kind="pdf" result={phase.result} onClose={onClose} />
      </Sheet>
    );
  }

  const progress = phase.name === 'running' ? phase.progress : undefined;
  return (
    <Sheet open={open} onClose={onClose} label="Split">
      <div className="flex flex-col gap-4 p-2">
        {progress ? (
          <>
            <RunHeading kind="pdf">{runCount(progress)}</RunHeading>
            <RunBar progress={progress} />
          </>
        ) : (
          <>
            <h2 className="sr-only">Split</h2>
            {modes.length > 1 && (
              <Segmented label="Split" value={mode} options={modes} onChange={setPicked} />
            )}
            {mode === 'every' && (
              <NumberField
                label="Pages in each file"
                suffix="pages"
                value={size}
                autoFocus
                onChange={setSize}
              />
            )}
            <p role="status" className="border-t border-line pt-3 font-semibold tabular-nums">
              <span className="font-normal text-text-2">{plural(count, 'page')} → </span>
              {parts.length && !pointless ? plural(parts.length, 'file') : '–'}
            </p>
          </>
        )}

        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={running ? cancel : onClose}>
            Cancel
          </Button>
          {!running && (
            <Button disabled={!parts.length || pointless} onClick={run}>
              {mode === 'selected' ? 'Extract' : 'Split'}
            </Button>
          )}
        </div>
      </div>
    </Sheet>
  );
}
