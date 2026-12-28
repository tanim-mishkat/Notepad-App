import { ChevronDown } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { Item } from '../../db';
import Button from '../../ui/Button';
import ErrorText from '../../ui/ErrorText';
import KindGlyph from '../../ui/KindGlyph';
import Segmented, { type Option } from '../../ui/Segmented';
import Sheet from '../../ui/Sheet';
import { toast } from '../../ui/toast';
import { countAnimated, imagesOf, runBatch, type BatchProgress, type BatchResult } from './batch';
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
  const [sizing, setSizing] = useState(false);
  const [animated, setAnimated] = useState(0);
  const [phase, setPhase] = useState<Phase>({ name: 'setup' });
  const abort = useRef<AbortController>(undefined);
  const mounted = useRef(false);
  const shown = useRef(open);
  // What a stopped run left to tell is told once: opening again starts over.
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open && phase.name === 'done' && phase.result.cancelled) setPhase({ name: 'setup' });
  }
  const sidesId = useId();

  useEffect(() => {
    mounted.current = true;
    void supportedOutputs().then((supported) => mounted.current && setFormats(supported));
    void countAnimated(items).then((count) => mounted.current && setAnimated(count));
    return () => {
      mounted.current = false;
      // Leaving ends the run; what is saved stays.
      abort.current?.abort();
    };
  }, [items]);

  // A sheet that is put away is not left working out of sight.
  useEffect(() => {
    shown.current = open;
    if (!open) abort.current?.abort();
  }, [open]);

  const output = toOutput(options);
  const maxSide = side === 'custom' ? Number(customSide) : (side ?? undefined);
  const running = phase.name === 'running';
  const sideMissing = side === 'custom' && !(maxSide! >= 1);
  // A size still to be typed is not folded away.
  const sizingOpen = sizing || sideMissing;
  const sideLabel = side === null ? 'Any' : sideMissing ? 'Custom' : `${maxSide} px`;

  async function start() {
    if (!output || running) return;
    const controller = new AbortController();
    abort.current = controller;
    setPhase({ name: 'running', progress: { done: 0, total: images.length, current: '' } });
    const result = await runBatch(
      images,
      { output, maxSide },
      (progress) => mounted.current && setPhase({ name: 'running', progress }),
      controller.signal,
    );
    const saved = result.saved.length;
    if (result.cancelled) {
      // Stopped: the selection is still wanted. What had failed is still told, here if the
      // sheet is in view.
      const told = mounted.current && shown.current && result.failed.length > 0;
      if (told) return setPhase({ name: 'done', result });
      if (saved) toast(`${saved} of ${result.total} saved`);
      if (!mounted.current) return;
      setPhase({ name: 'setup' });
      if (shown.current) onClose();
      return;
    }
    if (!mounted.current) return void (saved && toast(saved === 1 ? 'Saved' : `${saved} saved`));
    onDone?.();
    if (result.failed.length) return setPhase({ name: 'done', result });
    setPhase({ name: 'setup' });
    onClose();
    toast(saved === 1 ? 'Saved' : `${saved} saved`);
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
          <section className="border-t border-line">
            <h3>
              <button
                type="button"
                aria-expanded={sizingOpen}
                aria-controls={sidesId}
                onClick={() => setSizing(!sizingOpen)}
                className="flex min-h-11 w-full items-center justify-between gap-3 text-sm font-medium text-text-2"
              >
                Longest side{' '}
                <span className="flex items-center gap-1 text-text tabular-nums">
                  {sideLabel}
                  <ChevronDown
                    size={16}
                    className={`text-text-3 transition-transform ${sizingOpen ? 'rotate-180' : ''}`}
                    aria-hidden
                  />
                </span>
              </button>
            </h3>
            <div id={sidesId} hidden={!sizingOpen} className="pb-1">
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
            </div>
          </section>
          {animated > 0 && (
            <p className="text-sm text-text-2">Animated images keep only the first frame.</p>
          )}
        </>
      )}

      <div className="flex justify-end gap-2">
        <Button
          variant="secondary"
          onClick={() => {
            // A run that is stopped closes the sheet itself, unless it has failures to show.
            if (!running) return onClose();
            abort.current?.abort();
          }}
        >
          Cancel
        </Button>
        {!running && (
          <Button disabled={!images.length || !output || sideMissing} onClick={start}>
            Convert
          </Button>
        )}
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
