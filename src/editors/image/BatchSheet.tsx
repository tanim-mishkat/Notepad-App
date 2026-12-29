import { ChevronDown } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import type { Item } from '../../db';
import Button from '../../ui/Button';
import Segmented, { type Option } from '../../ui/Segmented';
import Sheet from '../../ui/Sheet';
import { runCount } from '../run';
import { RunBar, RunDone, RunHeading } from '../RunProgress';
import { useRun } from '../useRun';
import { countAnimated, imagesOf, runBatch } from './batch';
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
  /** Where there is a way to make one PDF of them instead: asked to take over. */
  onPdf?: () => void;
}

type Side = number | 'custom' | null;
const SIDES: Option<Side>[] = [
  { value: null, label: 'Any' },
  { value: 1280, label: '1280' },
  { value: 1920, label: '1920' },
  { value: 2560, label: '2560' },
  { value: 'custom', label: 'Custom' },
];

const count = (n: number) => `${n} ${n === 1 ? 'image' : 'images'}`;

function Content({ open, items, onClose, onDone, onPdf }: Props) {
  const images = imagesOf(items);
  const [formats, setFormats] = useState<OutFormat[]>(['jpeg', 'png']);
  const [options, setOptions] = useState(() => defaultOptions('jpeg'));
  const [side, setSide] = useState<Side>(null);
  const [customSide, setCustomSide] = useState('');
  const [sizing, setSizing] = useState(false);
  const [animated, setAnimated] = useState(0);
  const { phase, running, start: startRun, cancel } = useRun({ open, onClose, onDone });
  const sidesId = useId();

  useEffect(() => {
    let active = true;
    void supportedOutputs().then((supported) => active && setFormats(supported));
    void countAnimated(items).then((count) => active && setAnimated(count));
    return () => {
      active = false;
    };
  }, [items]);

  const output = toOutput(options);
  const maxSide = side === 'custom' ? Number(customSide) : (side ?? undefined);
  const sideMissing = side === 'custom' && !(maxSide! >= 1);
  // A size still to be typed is not folded away.
  const sizingOpen = sizing || sideMissing;
  const sideLabel = side === null ? 'Any' : sideMissing ? 'Custom' : `${maxSide} px`;

  const start = () =>
    output &&
    startRun(images.length, (onProgress, signal) =>
      runBatch(images, { output, maxSide }, onProgress, signal),
    );

  if (phase.name === 'done') {
    return <RunDone kind="image" result={phase.result} onClose={onClose} />;
  }

  const progress = phase.name === 'running' ? phase.progress : undefined;
  return (
    <div className="flex flex-col gap-4 p-2">
      <RunHeading kind="image">{progress ? runCount(progress) : count(images.length)}</RunHeading>

      {progress ? (
        <RunBar progress={progress} />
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
        {onPdf && !running && (
          <Button
            variant="ghost"
            className="mr-auto px-3"
            disabled={!images.length}
            onClick={onPdf}
          >
            As one PDF
          </Button>
        )}
        <Button
          variant="secondary"
          onClick={() => {
            // A run that is stopped closes the sheet itself, unless it has failures to show.
            if (!running) return onClose();
            cancel();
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
export default function BatchSheet({ open, items, onClose, onDone, onPdf }: Props) {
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
          onPdf={onPdf}
        />
      </div>
    </Sheet>
  );
}
