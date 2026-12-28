import {
  // Named for the axis drawn, which is the one the picture is mirrored across.
  CaretsToAxisDashedHorizontal,
  CaretsToAxisDashedVertical,
  Crop,
  History,
  LoaderCircle,
  MoveDiagonal,
  RotateCw,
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
import { navigate } from 'wouter/use-browser-location';
import FileSummary from '../../app/FileSummary';
import { formatBytes } from '../../app/format';
import WithBlob from '../../app/WithBlob';
import { getItem, type Item } from '../../db';
import { exportItem, itemHref } from '../../files/actions';
import Button from '../../ui/Button';
import { useDismissable } from '../../ui/dismiss';
import ErrorText from '../../ui/ErrorText';
import IconButton from '../../ui/IconButton';
import KindGlyph from '../../ui/KindGlyph';
import Segmented from '../../ui/Segmented';
import Sheet from '../../ui/Sheet';
import { toast } from '../../ui/toast';
import { TopBarSlot } from '../../ui/topBarSlot';
import { useSingleFlight } from '../../ui/useSingleFlight';
import CropBox from './CropBox';
import { dropDraft, leaveDraft, wantDraft, wantedDraft } from './drafts';
import {
  cropInView,
  editReducer,
  fitBox,
  initialEdits,
  isUntouched,
  naturalSize,
  ratioRect,
  sameEdits,
  toSource,
  viewSize,
  wholeRect,
  type EditAction,
  type EditState,
  type Rect,
  type Size,
} from './edits';
import { ImageError, outputSize, probe, type Edits, type ImageInfo } from './engine';
import './image.css';
import OutputSheet from './OutputSheet';
import Picture from './Picture';
import ResizeForm from './ResizeForm';

const dimensions = ({ width, height }: Size) => `${width} × ${height}`;

/** A step as it is read out, with the new size where it changed. */
function spoken(done: string, source: Size, before: Edits, after: Edits) {
  const size = dimensions(outputSize(source, after));
  return size === dimensions(outputSize(source, before)) ? done : `${done}, ${size}`;
}

/** Tells one picture's bytes from another's, for state that belongs to one of them. */
const blobIds = new WeakMap<Blob, number>();
let lastBlobId = 0;
function blobId(blob: Blob) {
  if (!blobIds.has(blob)) blobIds.set(blob, ++lastBlobId);
  return blobIds.get(blob)!;
}

const isLive = (id: string) =>
  getItem(id).then(
    (now) => !!now && now.trashedAt === null,
    () => false,
  );

/**
 * Edits that are left unsaved are not lost without a word: they are kept for the session,
 * and the toast brings the picture back with them.
 */
async function leaveWith(item: Item, state: EditState, blob: Blob) {
  const stayed = location.pathname === itemHref(item);
  // A picture that was deleted has its own Undo.
  if (!(await isLive(item.id))) return;
  // Still on its page, the picture broke or was replaced: there is nothing to bring back.
  if (stayed) return toast('Edits discarded');
  leaveDraft(item.id, state, blob);
  toast('Edits discarded', {
    label: 'Undo',
    run: () => {
      wantDraft(item.id);
      navigate(itemHref(item), { state: { inApp: true } });
      // Wanted by the screen this opens only: a picture deleted meanwhile does not keep it.
      void isLive(item.id).then((live) => live || dropDraft(item.id));
    },
  });
}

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

// From `md` the bar is one row above the picture, with the size between tools and buttons.
const BAR =
  'shrink-0 md:order-first md:flex md:min-h-14 md:items-center md:gap-2 md:border-b md:border-line md:px-2';
const ROW = 'border-t border-line pb-[env(safe-area-inset-bottom)] md:contents';
const NO_SCALE = { x: 1, y: 1 };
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
  const [state, dispatch] = useReducer(
    editReducer,
    { width: info.width, height: info.height },
    (size) => wantedDraft(item.id, size, blob) ?? initialEdits(size),
  );
  const { source, edits, scale, past } = state;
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

  // A live region speaks only when its text changes: the same words twice differ by a space.
  const say = (text: string) => setSaid((last) => (last === text ? `${text}\u00a0` : text));
  const act = (action: EditAction, done: string) => {
    const next = editReducer(state, action);
    // What changed nothing is not announced as done.
    if (next === state) return;
    dispatch(action);
    say(spoken(done, source, edits, next.edits));
  };
  const undo = () => act({ type: 'undo' }, 'Undone');

  const view = viewSize(source, edits);
  const options = ratios(view);
  /** The edits a crop in the making would leave. */
  const withCrop = (made: { rect: Rect; ratio: RatioKey }) => {
    const ratio = options.find(({ value }) => value === made.ratio)?.ratio;
    const rect = toSource(wholeRect(made.rect, ratio, view), source, edits);
    return { rect, edits: editReducer(state, { type: 'crop', rect }).edits };
  };
  const startCrop = () => setCrop({ rect: cropInView(source, edits), ratio: 'free' });
  const endCrop = (keep: boolean) => {
    if (!crop) return;
    if (keep) act({ type: 'crop', rect: withCrop(crop).rect }, 'Cropped');
    setCrop(null);
  };
  useDismissable(cropping, () => endCrop(false));

  // What the screen is left with, for the handlers and the goodbye below. A crop still being
  // made counts as made: brought back, it is applied.
  const leaving = crop ? editReducer(state, { type: 'crop', rect: withCrop(crop).rect }) : state;
  const latest = useRef({
    item,
    blob,
    state,
    leaving,
    here: false,
    delivered: undefined as Edits | undefined,
  });
  useEffect(() => {
    Object.assign(latest.current, { item, blob, state, leaving });
  });
  useEffect(() => {
    const now = latest.current;
    now.here = true;
    dropDraft(now.item.id);
    return () => {
      now.here = false;
      // Development mounts twice: only a screen that stays gone was left.
      queueMicrotask(() => {
        const { leaving, delivered } = now;
        // What was saved, exported or shared as it is now was not discarded.
        const kept = delivered && sameEdits(leaving.edits, delivered);
        if (!now.here && !kept && !isUntouched(leaving))
          void leaveWith(now.item, leaving, now.blob);
      });
    };
  }, []);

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
        const before = latest.current.state;
        const next = editReducer(before, { type: 'undo' });
        if (next === before) return;
        dispatch({ type: 'undo' });
        const text = spoken('Undone', before.source, before.edits, next.edits);
        setSaid((last) => (last === text ? `${text}\u00a0` : text));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cropping]);

  // While cropping, the whole picture is shown as it is turned; the crop is drawn over it.
  const shown = crop ? { rotate: edits.rotate, flipH: edits.flipH, flipV: edits.flipV } : edits;
  const inset = crop ? CROP_INSET : 0;
  const box = fitBox(crop ? view : outputSize(source, shown), {
    width: Math.max(0, stage.width - 2 * inset),
    height: Math.max(0, stage.height - 2 * inset),
  });
  const size = outputSize(source, leaving.edits);
  const untouched = isUntouched(state);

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
      icon: MoveDiagonal,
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
            {!untouched && past.length > 1 && (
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
                onSettle={() => say(`Crop ${dimensions(size)}`)}
              />
            )}
          </div>
        </div>
      </div>

      <p role="status" className="sr-only">
        {said}
      </p>

      <div className={BAR}>
        {/* Not live: it changes with every step of a drag. Steps are said above, when they end. */}
        <p className="truncate px-4 py-2 text-center text-sm text-text-2 tabular-nums md:order-2 md:ml-auto md:px-2 md:py-0">
          <span>{dimensions(size)}</span>
          {!crop && untouched && ` · ${formatBytes(blob.size)}`}
        </p>
        {crop ? (
          <div className={`${ROW} flex flex-col gap-2 p-2`}>
            <Segmented
              label="Ratio"
              className="md:order-1 md:w-88"
              value={crop.ratio}
              options={options}
              onChange={(value) => {
                const { ratio } = options.find((option) => option.value === value)!;
                const next = {
                  ratio: value,
                  rect: ratio ? ratioRect(crop.rect, ratio, view) : crop.rect,
                };
                setCrop(next);
                say(`Crop ${dimensions(outputSize(source, withCrop(next).edits))}`);
              }}
            />
            <div className="flex justify-end gap-2 md:order-3">
              <Button variant="secondary" onClick={() => endCrop(false)}>
                Cancel
              </Button>
              <Button onClick={() => endCrop(true)}>Done</Button>
            </div>
          </div>
        ) : (
          <div className={`${ROW} flex h-14 items-center gap-2 px-2`}>
            <div
              ref={tools}
              role="toolbar"
              aria-label="Image tools"
              onKeyDown={move}
              className="flex md:order-1"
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
              className="ml-auto md:order-3 md:ml-0"
              aria-haspopup="dialog"
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true });
                setSaving({ open: true, seen: true });
              }}
            >
              Save
            </Button>
          </div>
        )}
      </div>

      <Sheet
        open={resize.open}
        onClose={() => setResize((state) => ({ ...state, open: false }))}
        label="Resize"
      >
        {resize.seq > 0 && (
          <ResizeForm
            key={resize.seq}
            base={naturalSize(source, edits)}
            scale={scale ?? NO_SCALE}
            onCancel={() => setResize((state) => ({ ...state, open: false }))}
            onApply={(next) => {
              act({ type: 'resize', scale: next }, 'Resized');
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
          onDelivered={(sent) => {
            latest.current.delivered = sent;
          }}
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
      key={blobId(state.blob)}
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
