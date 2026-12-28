import {
  // Named for the axis drawn, which is the one the picture is mirrored across.
  CaretsToAxisDashedHorizontal,
  CaretsToAxisDashedVertical,
  Crop,
  History,
  LoaderCircle,
  RotateCw,
  Scaling,
  Undo2,
  type LucideIcon,
} from 'lucide-react';
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import FileSummary from '../../app/FileSummary';
import { formatBytes } from '../../app/format';
import WithBlob from '../../app/WithBlob';
import type { Item } from '../../db';
import { exportItem } from '../../files/actions';
import Button from '../../ui/Button';
import { useDismissable } from '../../ui/dismiss';
import ErrorText from '../../ui/ErrorText';
import IconButton from '../../ui/IconButton';
import KindGlyph from '../../ui/KindGlyph';
import Segmented from '../../ui/Segmented';
import Sheet from '../../ui/Sheet';
import { TopBarSlot } from '../../ui/topBarSlot';
import { useSingleFlight } from '../../ui/useSingleFlight';
import CropBox from './CropBox';
import {
  cropInView,
  editReducer,
  fitBox,
  initialEdits,
  naturalSize,
  ratioRect,
  toSource,
  viewSize,
  wholeRect,
  type EditAction,
  type Rect,
  type Size,
} from './edits';
import { ImageError, outputSize, probe, type ImageInfo } from './engine';
import './image.css';
import OutputSheet from './OutputSheet';
import Picture from './Picture';
import ResizeForm from './ResizeForm';

const dimensions = ({ width, height }: Size) => `${width} × ${height}`;

/** Follows an element's size. Stays at zero where nothing is laid out. */
function useSize() {
  const [element, ref] = useState<HTMLElement | null>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  useLayoutEffect(() => {
    if (!element || !window.ResizeObserver) return;
    // Reports once on observing, then on every change.
    const observer = new ResizeObserver(() =>
      setSize({ width: element.clientWidth, height: element.clientHeight }),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return [ref, size, element] as const;
}

type RatioKey = 'free' | 'original' | 'square' | 'four' | 'wide';

/** Named for the way the picture lies: 4:3 on a landscape, 3:4 on a portrait. */
function ratios(view: Size): { value: RatioKey; label: string; ratio?: number }[] {
  const tall = view.height > view.width;
  const shape = (long: number, short: number) => ({
    label: tall ? `${short}:${long}` : `${long}:${short}`,
    ratio: tall ? short / long : long / short,
  });
  return [
    { value: 'free', label: 'Free' },
    { value: 'original', label: 'Original', ratio: view.width / view.height },
    { value: 'square', label: '1:1', ratio: 1 },
    { value: 'four', ...shape(4, 3) },
    { value: 'wide', ...shape(16, 9) },
  ];
}

const BAR =
  'shrink-0 border-t border-line pb-[env(safe-area-inset-bottom)] md:order-first md:border-t-0 md:border-b md:pb-0';
/** Room for the crop handles around the picture. */
const CROP_INSET = 24;
const STEPS: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1 };

interface EditorProps {
  item: Item;
  blob: Blob;
  info: ImageInfo;
  onBroken: () => void;
}

function Editor({ item, blob, info, onBroken }: EditorProps) {
  const [{ source, edits, past }, dispatch] = useReducer(
    editReducer,
    { width: info.width, height: info.height },
    initialEdits,
  );
  const [crop, setCrop] = useState<{ rect: Rect; ratio: RatioKey } | null>(null);
  const [resize, setResize] = useState({ open: false, seq: 0 });
  // Mounted on first use: nothing is asked of the engine until a file is wanted.
  const [saving, setSaving] = useState({ open: false, seen: false });
  const [said, setSaid] = useState('');
  const [current, setCurrent] = useState(0);
  const slot = useContext(TopBarSlot);
  const [stageRef, stage, stageElement] = useSize();
  const tools = useRef<HTMLDivElement>(null);
  const cropping = crop !== null;

  const canUndo = past.length > 0;

  const act = (action: EditAction, done: string) => {
    dispatch(action);
    // A live region speaks only when its text changes: the same step twice differs by a space.
    setSaid((last) => (last === done ? `${done}\u00a0` : done));
  };
  const undo = () => canUndo && act({ type: 'undo' }, 'Undone');

  const view = viewSize(source, edits);
  const options = ratios(view);
  /** The crop being made, in source pixels. */
  const cropped = (made: { rect: Rect; ratio: RatioKey }) => {
    const ratio = options.find(({ value }) => value === made.ratio)?.ratio;
    return toSource(wholeRect(made.rect, ratio, view), source, edits);
  };
  const startCrop = () => setCrop({ rect: cropInView(source, edits), ratio: 'free' });
  const endCrop = (keep: boolean) => {
    if (!crop) return;
    if (keep) act({ type: 'crop', rect: cropped(crop) }, 'Cropped');
    setCrop(null);
  };
  useDismissable(cropping, () => endCrop(false));

  // Focus follows the mode: into the crop, and back to the tool that opened it.
  const wasCropping = useRef(false);
  useEffect(() => {
    if (cropping) stageElement?.querySelector<HTMLElement>('.crop-area')?.focus();
    else if (wasCropping.current) tools.current?.querySelector('button')?.focus();
    wasCropping.current = cropping;
  }, [cropping, stageElement]);

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return;
      if (event.key === 'Escape' && cropping) setCrop(null);
      const typing = (event.target as HTMLElement).matches?.('input, textarea');
      if (
        event.key.toLowerCase() === 'z' &&
        (event.ctrlKey || event.metaKey) &&
        !cropping &&
        !typing
      ) {
        event.preventDefault();
        if (!canUndo) return;
        dispatch({ type: 'undo' });
        setSaid((last) => (last === 'Undone' ? 'Undone\u00a0' : 'Undone'));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cropping, canUndo]);

  // While cropping, the whole picture is shown as it is turned; the crop is drawn over it.
  const shown = crop ? { rotate: edits.rotate, flipH: edits.flipH, flipV: edits.flipV } : edits;
  const inset = crop ? CROP_INSET : 0;
  const box = fitBox(crop ? view : outputSize(source, shown), {
    width: Math.max(0, stage.width - 2 * inset),
    height: Math.max(0, stage.height - 2 * inset),
  });
  const pending = crop
    ? editReducer({ source, edits, past }, { type: 'crop', rect: cropped(crop) }).edits
    : edits;
  const size = outputSize(source, pending);
  const pristine = !crop && past.length === 0 && Object.keys(edits).length === 0;

  const TOOLS: { label: string; icon: LucideIcon; run: () => void; popup?: boolean }[] = [
    { label: 'Crop', icon: Crop, run: startCrop },
    { label: 'Rotate', icon: RotateCw, run: () => act({ type: 'rotate' }, 'Rotated') },
    {
      label: 'Flip horizontal',
      icon: CaretsToAxisDashedVertical,
      run: () => act({ type: 'flip', axis: 'h' }, 'Flipped'),
    },
    {
      label: 'Flip vertical',
      icon: CaretsToAxisDashedHorizontal,
      run: () => act({ type: 'flip', axis: 'v' }, 'Flipped'),
    },
    {
      label: 'Resize',
      icon: Scaling,
      run: () => setResize(({ seq }) => ({ open: true, seq: seq + 1 })),
      popup: true,
    },
  ];

  // One tab stop; arrows move between the tools.
  function move(event: KeyboardEvent) {
    const buttons = [...(tools.current?.querySelectorAll('button') ?? [])];
    const step = STEPS[event.key];
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? buttons.length - 1
          : step && (current + step + buttons.length) % buttons.length;
    if (next === undefined) return;
    event.preventDefault();
    buttons[next]?.focus();
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {slot &&
        !cropping &&
        createPortal(
          <>
            {past.length > 1 && (
              <IconButton
                icon={History}
                label="Reset"
                onClick={() => act({ type: 'reset' }, 'Reset')}
              />
            )}
            <IconButton
              icon={Undo2}
              label="Undo"
              aria-disabled={!canUndo || undefined}
              className="aria-disabled:opacity-40"
              onClick={undo}
            />
          </>,
          slot,
        )}

      <div ref={stageRef} className="relative min-h-0 flex-1 overflow-hidden">
        <div className="absolute inset-0 grid place-items-center">
          <div className="relative" style={{ width: box.width, height: box.height }}>
            <Picture
              blob={blob}
              alt={item.name}
              source={source}
              edits={shown}
              box={box}
              pixelated={box.enlarged}
              onError={onBroken}
            />
            {crop && (
              <CropBox
                rect={crop.rect}
                bounds={view}
                scale={{ x: box.width / view.width, y: box.height / view.height }}
                ratio={options.find(({ value }) => value === crop.ratio)?.ratio}
                onChange={(rect) => setCrop({ ...crop, rect })}
              />
            )}
          </div>
        </div>
      </div>

      <p className="shrink-0 truncate px-4 py-2 text-center text-sm text-text-2 tabular-nums">
        <span aria-live="polite">{dimensions(size)}</span>
        {pristine && ` · ${formatBytes(blob.size)}`}
      </p>
      <p role="status" className="sr-only">
        {said}
      </p>

      {crop ? (
        <div className={BAR}>
          <div className="flex flex-col gap-2 p-2 md:flex-row md:items-center">
            <Segmented
              label="Ratio"
              className="md:flex-1"
              value={crop.ratio}
              options={options}
              onChange={(value) => {
                const { ratio } = options.find((option) => option.value === value)!;
                setCrop({
                  ratio: value,
                  rect: ratio ? ratioRect(crop.rect, ratio, view) : crop.rect,
                });
              }}
            />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => endCrop(false)}>
                Cancel
              </Button>
              <Button onClick={() => endCrop(true)}>Done</Button>
            </div>
          </div>
        </div>
      ) : (
        <div className={BAR}>
          <div className="flex h-14 items-center gap-2 px-2">
            <div
              ref={tools}
              role="toolbar"
              aria-label="Image tools"
              onKeyDown={move}
              className="flex"
            >
              {TOOLS.map(({ label, icon, run, popup }, index) => (
                <IconButton
                  key={label}
                  icon={icon}
                  label={label}
                  aria-haspopup={popup ? 'dialog' : undefined}
                  tabIndex={index === current ? 0 : -1}
                  onFocus={() => setCurrent(index)}
                  onClick={(event) => {
                    // Safari does not focus clicked buttons; a sheet returns focus here.
                    event.currentTarget.focus({ preventScroll: true });
                    run();
                  }}
                />
              ))}
            </div>
            <Button
              className="ml-auto"
              aria-haspopup="dialog"
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true });
                setSaving({ open: true, seen: true });
              }}
            >
              Save
            </Button>
          </div>
        </div>
      )}

      <Sheet
        open={resize.open}
        onClose={() => setResize((state) => ({ ...state, open: false }))}
        label="Resize"
      >
        {resize.seq > 0 && (
          <ResizeForm
            key={resize.seq}
            base={naturalSize(source, edits)}
            size={outputSize(source, edits)}
            onCancel={() => setResize((state) => ({ ...state, open: false }))}
            onApply={(next) => {
              act({ type: 'resize', size: next }, 'Resized');
              setResize((state) => ({ ...state, open: false }));
            }}
          />
        )}
      </Sheet>
      {saving.seen && (
        <OutputSheet
          open={saving.open}
          onClose={() => setSaving({ open: false, seen: true })}
          item={item}
          blob={blob}
          info={info}
          edits={edits}
        />
      )}
    </div>
  );
}

/** For a file that cannot be shown: why, and the original still leaves as it is. */
function Problem({ item, message }: { item: Item; message: string }) {
  const once = useSingleFlight();
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-center">
      <KindGlyph kind="image" />
      <p className="max-w-full font-medium [overflow-wrap:anywhere]">{item.name}</p>
      <p className="text-sm text-text-3 tabular-nums">{formatBytes(item.size)}</p>
      <ErrorText>{message}.</ErrorText>
      <div className="mt-3 flex gap-3">
        <Button onClick={() => once(() => exportItem(item.id, 'share'))}>Share</Button>
        <Button variant="secondary" onClick={() => once(() => exportItem(item.id, 'save'))}>
          Save copy
        </Button>
      </div>
    </div>
  );
}

/** A `Blob` typed by its content, which an SVG needs to be drawn. */
const typed = (blob: Blob, format: string) => {
  const type = `image/${format === 'svg' ? 'svg+xml' : format}`;
  return blob.type === type ? blob : blob.slice(0, blob.size, type);
};

function Loader({ item, blob }: { item: Item; blob: Blob }) {
  const [state, setState] = useState<{ info: ImageInfo; blob: Blob } | { error: ImageError }>();

  useEffect(() => {
    let active = true;
    probe(blob).then(
      (info) => active && setState({ info, blob: typed(blob, info.format) }),
      (error: ImageError) => active && setState({ error }),
    );
    return () => {
      active = false;
    };
  }, [blob]);

  if (!state) {
    return (
      <div role="status" aria-label="Loading" className="grid flex-1 place-items-center">
        {/* Only for a slow file: most open before it would show. */}
        <LoaderCircle
          size={22}
          className="animate-spin text-text-3 transition delay-300 starting:opacity-0"
          aria-hidden
        />
      </div>
    );
  }
  if ('error' in state) return <Problem item={item} message={state.error.message} />;
  return (
    <Editor
      item={item}
      blob={state.blob}
      info={state.info}
      onBroken={() => setState({ error: new ImageError('unreadable') })}
    />
  );
}

/** The image screen: the picture, its tools, and the way out as a new file. */
export default function ImageScreen({ item }: { item: Item }) {
  return (
    <WithBlob item={item}>
      {(blob) => (blob ? <Loader item={item} blob={blob} /> : <FileSummary item={item} />)}
    </WithBlob>
  );
}
