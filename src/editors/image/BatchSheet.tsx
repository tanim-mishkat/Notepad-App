import { useEffect, useRef, useState } from 'react';
import type { Item } from '../../db';
import Button from '../../ui/Button';
import ErrorText from '../../ui/ErrorText';
import KindGlyph from '../../ui/KindGlyph';
import Segmented, { type Option } from '../../ui/Segmented';
import Sheet from '../../ui/Sheet';
import { toast } from '../../ui/toast';
import { imagesOf, runBatch, type BatchProgress, type BatchResult } from './batch';
import { supportedOutputs, type OutFormat } from './engine';
import './image.css';
import NumberField from './NumberField';
import OutputFields from './OutputFields';
import { defaultOptions, toOutput } from './output';

interface Props {
  open: boolean;
  /** Anything that is not an image is left out. */
  items: Item[];
  onClose: () => void;
  /** After a run, whatever came of it. */
  onDone?: () => void;
}

type Side = number | 'custom' | null;
const SIDES: Option<Side>[] = [
  { value: null, label: 'Any' },
  { value: 1280, label: '1280' },
  { value: 1920, label: '1920' },
  { value: 2560, label: '2560' },
  { value: 'custom', label: 'Custom' },
];

type Phase =
  | { name: 'setup' }
  | { name: 'running'; progress: BatchProgress }
  | { name: 'done'; result: BatchResult };

const count = (n: number) => `${n} ${n === 1 ? 'image' : 'images'}`;

function Content({ open, items, onClose, onDone }: Props) {
  const images = imagesOf(items);
  const [formats, setFormats] = useState<OutFormat[]>(['jpeg', 'png']);
  const [options, setOptions] = useState(() => defaultOptions('jpeg'));
  const [side, setSide] = useState<Side>(null);
  const [customSide, setCustomSide] = useState('');
  const [phase, setPhase] = useState<Phase>({ name: 'setup' });
  const abort = useRef<AbortController>(undefined);

  useEffect(() => {
    let active = true;
    void supportedOutputs().then((supported) => active && setFormats(supported));
    return () => {
      active = false;
      // Leaving ends the run; what is saved stays.
      abort.current?.abort();
    };
  }, []);

  // A sheet that is put away is not left working out of sight.
  useEffect(() => {
    if (!open) abort.current?.abort();
  }, [open]);

  const output = toOutput(options);
  const maxSide = side === 'custom' ? Number(customSide) : (side ?? undefined);
  const running = phase.name === 'running';

  async function start() {
    if (!output || running) return;
    const controller = new AbortController();
    abort.current = controller;
    setPhase({ name: 'running', progress: { done: 0, total: images.length, current: '' } });
    const result = await runBatch(
      images,
      { output, maxSide },
      (progress) => setPhase({ name: 'running', progress }),
      controller.signal,
    );
    onDone?.();
    const saved = result.saved.length;
    if (result.failed.length) return setPhase({ name: 'done', result });
    onClose();
    if (result.cancelled) {
      if (saved) toast(`${saved} of ${result.total} saved`);
    } else {
      toast(saved === 1 ? 'Saved' : `${saved} saved`);
    }
  }

  if (phase.name === 'done') {
    const { saved, failed, total } = phase.result;
    return (
      <div className="flex flex-col gap-2 p-2">
        {/* A live region around the heading: the heading keeps its name. */}
        <div role="status" className="flex items-center gap-3 pb-2">
          <KindGlyph kind="image" />
          <h2 className="font-semibold tabular-nums">
            {saved.length} of {total} saved
          </h2>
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

  const progress = running ? phase.progress : undefined;
  return (
    <div className="flex flex-col gap-4 p-2">
      <div role="status" className="flex items-center gap-3">
        <KindGlyph kind="image" />
        <h2 className="font-semibold tabular-nums">
          {progress
            ? `${Math.min(progress.done + 1, progress.total)} of ${progress.total}`
            : count(images.length)}
        </h2>
      </div>

      {progress ? (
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
      ) : (
        <>
          <OutputFields options={options} onChange={setOptions} formats={formats} />
          <section>
            <h3 className="pb-2 text-sm font-medium text-text-2">Longest side</h3>
            <Segmented label="Longest side" value={side} options={SIDES} onChange={setSide} />
            {side === 'custom' && (
              <NumberField
                label="Longest side in pixels"
                suffix="px"
                value={customSide}
                autoFocus
                className="mt-2"
                onChange={setCustomSide}
              />
            )}
          </section>
        </>
      )}

      <div className="flex justify-end gap-2">
        <Button
          variant="secondary"
          onClick={() => {
            abort.current?.abort();
            if (!running) onClose();
          }}
        >
          Cancel
        </Button>
        <Button
          disabled={!images.length || !output || (side === 'custom' && !(maxSide! >= 1))}
          loading={running}
          onClick={start}
        >
          Convert
        </Button>
      </div>
    </div>
  );
}

/** One format, size limit and longest side for every image in `items`. */
export default function BatchSheet({ open, items, onClose, onDone }: Props) {
  // A new set of items starts a new form; the old one stays while the sheet closes.
  const [shown, setShown] = useState({ items, seq: 0 });
  if (shown.items !== items) setShown({ items, seq: shown.seq + 1 });

  return (
    <Sheet open={open} onClose={onClose} label="Convert images">
      <div data-kind="image">
        <Content
          key={shown.seq}
          open={open}
          items={shown.items}
          onClose={onClose}
          onDone={onDone}
        />
      </div>
    </Sheet>
  );
}
