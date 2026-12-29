import { useRef, useState } from 'react';
import type { Item } from '../../db';
import { errorMessage } from '../../files/errors';
import ErrorText from '../../ui/ErrorText';
import Segmented from '../../ui/Segmented';
import Sheet from '../../ui/Sheet';
import NumberField from '../image/NumberField';
import SaveRow from '../SaveRow';
import { Arrow } from '../SizeChange';
import { useDelivery } from '../useDelivery';
import { resizePages, type Size } from './engine';
import { savePdfBeside } from './save';
import {
  customSize,
  decimalNumber,
  defaultUnit,
  inUnit,
  PAPER,
  resizedName,
  sizeLabel,
  toPageSize,
  type Paper,
  type Unit,
} from './tools';

interface Props {
  open: boolean;
  onClose: () => void;
  item: Item;
  blob: Blob;
  /** Every page as displayed, in points. */
  pages: Size[];
  /** Told of a write the engine turned down. */
  onRefused: (error: unknown) => void;
}

const PAPERS: { value: Paper; label: string }[] = [
  { value: 'a4', label: 'A4' },
  { value: 'letter', label: 'Letter' },
  { value: 'custom', label: 'Custom' },
];
const UNITS: { value: Unit; label: string }[] = [
  { value: 'mm', label: 'mm' },
  { value: 'in', label: 'in' },
];

const sameSize = (a: Size, b: Size) =>
  Math.abs(a.width - b.width) < 1 && Math.abs(a.height - b.height) < 1;

/** Every page onto one paper size, scaled to fit. */
export default function ResizeSheet({ open, onClose, item, blob, pages, onRefused }: Props) {
  const first = pages[0]!;
  const [unit, setUnit] = useState<Unit>(() => defaultUnit(navigator.language));
  const [paper, setPaper] = useState<Paper>(() => (unit === 'in' ? 'letter' : 'a4'));
  const [custom, setCustom] = useState(() => ({
    width: inUnit(first.width, unit),
    height: inUnit(first.height, unit),
  }));
  const [failed, setFailed] = useState('');
  // Made when asked for, and once for the same choice.
  const made = useRef<{ key: string; result: Promise<Blob> }>(undefined);

  const typed = customSize(custom.width, custom.height, unit);
  const size = toPageSize(paper, typed);
  const chosen = size === null ? null : typeof size === 'string' ? PAPER[size] : size;
  // Each page keeps the way it lies.
  const lying = (target: Size): Size =>
    first.width > first.height === target.width > target.height || first.width === first.height
      ? target
      : { width: target.height, height: target.width };
  const mixed = pages.some((page) => !sameSize(page, first));
  const same = !mixed && !!chosen && sameSize(lying(chosen), first);

  const ready = () => {
    if (size === null) return Promise.reject(new Error('Nothing to save'));
    const key = JSON.stringify(size);
    if (made.current?.key !== key) {
      const result = resizePages(blob, size);
      made.current = { key, result };
      result.catch((error: unknown) => {
        if (made.current?.result === result) made.current = undefined;
        setFailed(errorMessage(error, 'Could not resize. Try again.'));
        onRefused(error);
      });
    }
    return made.current.result;
  };

  const { task, problem, clearProblem, save, send } = useDelivery<Blob>({
    open,
    busy: false,
    ready,
    fileOf: (wanted) => ({ blob: wanted, name: resizedName(item.name) }),
    keep: (wanted) => savePdfBeside(item, wanted, resizedName(item.name)),
    onClose,
  });

  const changed = () => {
    setFailed('');
    clearProblem();
  };
  const switchUnit = (next: Unit) => {
    changed();
    // What was typed stays the same size in the other unit.
    if (typed) setCustom({ width: inUnit(typed.width, next), height: inUnit(typed.height, next) });
    setUnit(next);
  };
  const side = (key: 'width' | 'height') => (text: string) => {
    changed();
    setCustom({ ...custom, [key]: text });
  };

  return (
    <Sheet open={open} onClose={onClose} label="Resize pages">
      <div className="flex flex-col gap-4 p-2">
        <h2 className="sr-only">Resize pages</h2>
        <Segmented
          label="Page size"
          value={paper}
          options={PAPERS}
          disabled={!!task}
          onChange={(next) => {
            changed();
            setPaper(next);
          }}
        />
        {paper === 'custom' && (
          <div className="flex items-center gap-2">
            <NumberField
              label={`Width in ${unit}`}
              prefix="W"
              inputMode="decimal"
              clean={decimalNumber}
              value={custom.width}
              disabled={!!task}
              className="flex-1"
              onChange={side('width')}
            />
            <NumberField
              label={`Height in ${unit}`}
              prefix="H"
              inputMode="decimal"
              clean={decimalNumber}
              value={custom.height}
              disabled={!!task}
              className="flex-1"
              onChange={side('height')}
            />
            <Segmented
              label="Unit"
              className="w-24 shrink-0"
              value={unit}
              options={UNITS}
              disabled={!!task}
              onChange={switchUnit}
            />
          </div>
        )}

        <div className="border-t border-line pt-3">
          <div className="flex min-h-12 flex-col justify-center gap-1">
            <p className="flex flex-wrap items-center gap-2 font-semibold tabular-nums">
              <span className="font-normal text-text-2">
                {mixed ? 'Mixed sizes' : sizeLabel(first, unit)}
              </span>
              <Arrow />
              {chosen ? sizeLabel(lying(chosen), unit) : <span className="text-text-3">–</span>}
            </p>
            <p className="text-sm text-text-2">
              {same ? 'Already this size.' : 'Pages are scaled to fit. Nothing is cut off.'}
            </p>
          </div>
        </div>

        {(failed || problem) && <ErrorText>{failed || problem}</ErrorText>}
        <SaveRow
          unusable={size === null || same}
          busy={false}
          task={task}
          onShare={send('share')}
          onExport={send('save')}
          onSave={save}
        />
      </div>
    </Sheet>
  );
}
