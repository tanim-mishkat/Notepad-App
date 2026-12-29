import {
  ArrowLeft,
  ArrowRight,
  FilePlus2,
  FileWarning,
  History,
  Images,
  LayoutGrid,
  LoaderCircle,
  Lock,
  RotateCw,
  Scaling,
  Scissors,
  Search,
  Shrink,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut,
  type LucideIcon,
} from 'lucide-react';
import {
  useCallback,
  useContext,
  useEffect,
  useReducer,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { navigate } from 'wouter/use-browser-location';
import FileSummary from '../../app/FileSummary';
import { formatBytes } from '../../app/format';
import WithBlob from '../../app/WithBlob';
import type { Item } from '../../db';
import { exportItem, itemHref } from '../../files/actions';
import { errorMessage } from '../../files/errors';
import Button from '../../ui/Button';
import { useDismissable } from '../../ui/dismiss';
import ErrorText from '../../ui/ErrorText';
import IconButton from '../../ui/IconButton';
import KindGlyph from '../../ui/KindGlyph';
import Sheet from '../../ui/Sheet';
import TextField from '../../ui/TextField';
import { toast } from '../../ui/toast';
import { TopBarSlot } from '../../ui/topBarSlot';
import { useSingleFlight } from '../../ui/useSingleFlight';
import { discardWithUndo, dropDraft, wantedDraft } from '../drafts';
import NumberField from '../image/NumberField';
import AddPagesSheet, { type Added } from './AddPagesSheet';
import CompressSheet from './CompressSheet';
import { assemble, open as openPdf, type PdfDocument, type PdfError } from './engine';
import Organiser from './Organiser';
import {
  initialPages,
  isUntouched,
  organiseReducer,
  toAssemble,
  type OrganiseAction,
  type OrganiseState,
  type Slot,
} from './organise';
import './pdf.css';
import ResizeSheet from './ResizeSheet';
import { savePdfBeside } from './save';
import SearchBar from './SearchBar';
import SplitSheet from './SplitSheet';
import ToImagesSheet from './ToImagesSheet';
import { editedName, mergedName, refusal, VIEW_ONLY } from './tools';
import { useFind } from './useFind';
import Viewer, { type ViewerHandle } from './Viewer';

// From `md` the bar is one row above the pages, as on the image screen.
const BAR =
  'shrink-0 md:order-first md:flex md:min-h-14 md:items-center md:gap-2 md:border-b md:border-line md:px-2';
const ROW = 'border-t border-line pb-[env(safe-area-inset-bottom)] md:contents';
const STEPS: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1 };

/** An arrangement left unsaved, with the files its added pages come from. */
interface Draft {
  state: OrganiseState;
  added: Added[];
}

interface Tool {
  label: string;
  icon: LucideIcon;
  run: () => void;
  popup?: boolean;
  pressed?: boolean;
  off?: boolean;
}

/** One tab stop; arrows move between the tools. */
function Toolbar({ label, tools }: { label: string; tools: Tool[] }) {
  const bar = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState(0);
  const at = Math.min(current, tools.length - 1);

  function move(event: KeyboardEvent) {
    const buttons = [...(bar.current?.querySelectorAll('button') ?? [])];
    const step = STEPS[event.key];
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? buttons.length - 1
          : step && (at + step + buttons.length) % buttons.length;
    if (next === undefined) return;
    event.preventDefault();
    buttons[next]?.focus();
  }

  return (
    <div ref={bar} role="toolbar" aria-label={label} onKeyDown={move} className="flex md:order-1">
      {tools.map(({ label, icon, run, popup, pressed, off }, index) => (
        <IconButton
          key={label}
          icon={icon}
          label={label}
          aria-haspopup={popup ? 'dialog' : undefined}
          aria-pressed={pressed}
          aria-disabled={off || undefined}
          tabIndex={index === at ? 0 : -1}
          className="aria-disabled:opacity-40 aria-pressed:bg-accent/15 aria-pressed:text-accent"
          onFocus={() => setCurrent(index)}
          onClick={(event) => {
            // Safari does not focus clicked buttons; a sheet returns focus here.
            event.currentTarget.focus({ preventScroll: true });
            if (!off) run();
          }}
        />
      ))}
    </div>
  );
}

interface WorkspaceProps {
  item: Item;
  blob: Blob;
  doc: PdfDocument;
}

type SheetName = 'compress' | 'resize' | 'images' | 'split' | 'add' | 'jump';

function Workspace({ item, blob, doc }: WorkspaceProps) {
  const { pages } = doc.info;
  const count = pages.length;
  // Known of some files at once; of a damaged one only when a write is turned down.
  const [readOnly, setReadOnly] = useState<string | undefined>(doc.info.readOnly);
  const refused = (error: unknown) => {
    const why = refusal(error);
    if (why) setReadOnly(why);
  };
  const [draft] = useState(() =>
    wantedDraft<Draft>(item.id, blob, ({ state }) => state.first.length === count),
  );
  const [state, dispatch] = useReducer(
    organiseReducer,
    count,
    (n) => draft?.state ?? initialPages(n),
  );
  const [added, setAdded] = useState<Added[]>(() => draft?.added ?? []);
  // An arrangement brought back is shown where it was made.
  const [mode, setMode] = useState<'view' | 'pages'>(draft ? 'pages' : 'view');
  const [page, setPage] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState('');
  // Mounted on first use: nothing is asked of the engine until a tool is wanted.
  const [sheet, setSheet] = useState<{
    name?: SheetName;
    seen: Partial<Record<SheetName, number>>;
  }>({
    seen: {},
  });
  const [said, setSaid] = useState('');
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const [jump, setJump] = useState('');
  const slot = useContext(TopBarSlot);
  const viewer = useRef<ViewerHandle>(null);
  const arranging = mode === 'pages';

  const find = useFind(doc, finding ? query : '', () => viewer.current?.page() ?? 0);

  const show = (name: SheetName) =>
    setSheet(({ seen }) => ({ name, seen: { ...seen, [name]: (seen[name] ?? 0) + 1 } }));
  const hide = () => setSheet(({ seen }) => ({ seen }));

  // A live region speaks only when its text changes: the same words twice differ by a space.
  const say = (text: string) => setSaid((last) => (last === text ? `${text}\u00a0` : text));
  const act = (action: OrganiseAction, done?: string) => {
    const next = organiseReducer(state, action);
    // What changed nothing is not announced as done.
    if (next === state) return;
    setProblem('');
    dispatch(action);
    if (done) say(done);
  };

  // What the screen is left with, for the goodbye below.
  const latest = useRef({
    item,
    blob,
    state,
    added,
    here: false,
    delivered: undefined as Slot[] | undefined,
  });
  useEffect(() => {
    Object.assign(latest.current, { item, blob, state, added });
  });
  // The other files' documents, opened when a page of theirs is first drawn.
  const opened = useRef(new Map<Blob, Promise<PdfDocument>>());
  useEffect(() => {
    const all = opened.current;
    return () => {
      for (const one of all.values()) void one.then((other) => other.destroy()).catch(() => {});
    };
  }, []);
  const docOf = useCallback(
    (source: number) => {
      if (source === 0) return Promise.resolve(doc);
      const from = latest.current.added[source - 1]!.blob;
      if (!opened.current.has(from)) opened.current.set(from, openPdf(from));
      return opened.current.get(from)!;
    },
    [doc],
  );
  const blobOf = (source: number) => (source === 0 ? blob : added[source - 1]!.blob);
  const sizeOf = (slot: Slot) =>
    (slot.source === 0 ? pages : added[slot.source - 1]!.pages)[slot.page]!;
  const nameOf = (source: number) => (source === 0 ? undefined : added[source - 1]?.name);

  const order = state.pages.map((slot) => slot.key);
  const chosen = state.pages.filter((slot) => state.selected.has(slot.key)).map((slot) => slot.key);
  const positions = state.pages.flatMap((slot, i) => (state.selected.has(slot.key) ? [i] : []));
  // The same pages as the file has them, for a tool that works on the file itself.
  const ownSelected = state.pages
    .filter((slot) => slot.source === 0 && state.selected.has(slot.key))
    .map((slot) => slot.page)
    .sort((a, b) => a - b);
  const untouched = isUntouched(state);

  useEffect(() => {
    const now = latest.current;
    now.here = true;
    dropDraft(now.item.id);
    return () => {
      now.here = false;
      // Development mounts twice: only a screen that stays gone was left.
      queueMicrotask(() => {
        const { state, added, delivered } = now;
        // What was saved as it is now was not discarded.
        if (now.here || isUntouched(state) || delivered === state.pages) return;
        void discardWithUndo(now.item, { state, added } satisfies Draft, now.blob);
      });
    };
  }, []);

  async function save() {
    if (saving || untouched || !state.pages.length) return;
    setSaving(true);
    setProblem('');
    const kept = state.pages;
    try {
      const wanted = toAssemble(kept);
      const made = await assemble(wanted.sources.map(blobOf), wanted.pages);
      const name = (wanted.sources.some((source) => source > 0) ? mergedName : editedName)(
        item.name,
      );
      const created = await savePdfBeside(item, made, name);
      toast('Saved');
      latest.current.delivered = kept;
      // Whoever left meanwhile stays where they went.
      if (!latest.current.here) return;
      // The result takes the place of the screen it was made on; Back still leads out of it.
      navigate(itemHref(created), { replace: true, state: history.state });
    } catch (error) {
      if (!latest.current.here) return;
      setProblem(errorMessage(error, 'Could not save. Try again.'));
      refused(error);
    } finally {
      if (latest.current.here) setSaving(false);
    }
  }

  const leavePages = () => {
    setMode('view');
    say('Viewing');
  };
  const closeFind = () => {
    setFinding(false);
    setQuery('');
  };
  // Back closes what was opened last: the search, then the arranging.
  useDismissable(arranging, leavePages);
  useDismissable(finding && !arranging, closeFind);

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return;
      const typing = (event.target as HTMLElement).matches?.('input, textarea');
      if (event.key === 'Escape' && !typing) {
        if (arranging) setMode('view');
        else if (finding) closeFind();
      }
      if (
        event.key.toLowerCase() === 'z' &&
        (event.ctrlKey || event.metaKey) &&
        arranging &&
        !typing
      ) {
        event.preventDefault();
        const before = latest.current.state;
        if (organiseReducer(before, { type: 'undo' }) === before) return;
        dispatch({ type: 'undo' });
        setSaid((last) => (last === 'Undone' ? 'Undone\u00a0' : 'Undone'));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [arranging, finding]);

  const onFind = useCallback(() => {
    setMode('view');
    setFinding(true);
  }, []);

  const pagesTool: Tool = {
    label: 'Pages',
    icon: LayoutGrid,
    pressed: arranging,
    run: () => (arranging ? leavePages() : (setMode('pages'), closeFind(), say('Arranging pages'))),
  };
  const viewTools: Tool[] = [
    {
      label: 'Find',
      icon: Search,
      run: () => (finding ? closeFind() : setFinding(true)),
      pressed: finding,
    },
    ...(readOnly
      ? []
      : [
          pagesTool,
          { label: 'Compress', icon: Shrink, run: () => show('compress'), popup: true },
          { label: 'Resize pages', icon: Scaling, run: () => show('resize'), popup: true },
          { label: 'Save as images', icon: Images, run: () => show('images'), popup: true },
        ]),
  ];
  const none = chosen.length === 0;
  const pageTools: Tool[] = [
    pagesTool,
    ...(none
      ? [
          { label: 'Add pages', icon: FilePlus2, run: () => show('add'), popup: true },
          {
            label: 'Split',
            icon: Scissors,
            run: () => show('split'),
            popup: true,
            off: order.length < 2,
          },
        ]
      : [
          {
            label: 'Rotate',
            icon: RotateCw,
            run: () => act({ type: 'rotate', keys: chosen }, 'Rotated'),
          },
          {
            label: 'Delete',
            icon: Trash2,
            run: () => act({ type: 'delete', keys: chosen }, 'Deleted'),
          },
          { label: 'Split', icon: Scissors, run: () => show('split'), popup: true },
          {
            label: 'Move earlier',
            icon: ArrowLeft,
            run: () => act({ type: 'nudge', keys: chosen, by: -1 }, 'Moved'),
            off: positions[0] === 0 && positions.at(-1) === positions.length - 1,
          },
          {
            label: 'Move later',
            icon: ArrowRight,
            run: () => act({ type: 'nudge', keys: chosen, by: 1 }, 'Moved'),
            off:
              positions.at(-1) === order.length - 1 &&
              positions[0] === order.length - positions.length,
          },
        ]),
  ];

  const goToPage = (event: FormEvent) => {
    event.preventDefault();
    const wanted = Number(jump);
    if (!(wanted >= 1)) return;
    hide();
    viewer.current?.goTo(Math.min(count, wanted) - 1);
  };

  const all = chosen.length === order.length;
  const ReadOnlyIcon = readOnly === 'protected' ? Lock : FileWarning;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {slot &&
        arranging &&
        createPortal(
          <>
            {!untouched && state.past.length > 1 && (
              <IconButton
                icon={History}
                label="Reset"
                onClick={() => act({ type: 'reset' }, 'Reset')}
              />
            )}
            <IconButton
              icon={Undo2}
              label="Undo"
              aria-disabled={!state.past.length || undefined}
              className="aria-disabled:opacity-40"
              onClick={() => act({ type: 'undo' }, 'Undone')}
            />
          </>,
          slot,
        )}

      {finding && !arranging && (
        <SearchBar
          query={query}
          onQuery={setQuery}
          count={find.count}
          index={find.index}
          scanning={find.scanning}
          onNext={find.next}
          onPrevious={find.previous}
          onClose={closeFind}
        />
      )}

      <div className={`min-h-0 flex-1 flex-col ${arranging ? 'hidden' : 'flex'}`}>
        <Viewer
          ref={viewer}
          doc={doc}
          name={item.name}
          active={!arranging}
          hits={finding ? find.pages : undefined}
          current={finding ? find.current : null}
          onPage={setPage}
          onZoom={setZoom}
          onFind={onFind}
        />
      </div>
      {arranging && (
        <Organiser
          state={state}
          act={act}
          sizeOf={sizeOf}
          docOf={docOf}
          nameOf={nameOf}
          busy={saving}
        />
      )}

      <p role="status" className="sr-only">
        {said}
      </p>

      <div className={BAR}>
        {arranging ? (
          <>
            <div className="flex min-h-10 items-center gap-2 pr-2 pl-4 md:order-2 md:ml-auto md:px-0">
              {problem ? (
                <ErrorText className="flex-1">{problem}</ErrorText>
              ) : (
                <p className="flex-1 truncate text-sm text-text-2 tabular-nums">
                  {none
                    ? `${order.length} ${order.length === 1 ? 'page' : 'pages'}`
                    : `${chosen.length} of ${order.length} selected`}
                </p>
              )}
              {order.length > 0 && (
                <Button
                  variant="ghost"
                  className="min-h-10 px-3 text-text"
                  onClick={() => act({ type: all ? 'clear' : 'selectAll' })}
                >
                  {all ? 'Clear' : 'Select all'}
                </Button>
              )}
            </div>
            <div className={`${ROW} flex h-14 items-center gap-2 px-2`}>
              <Toolbar label="Page tools" tools={pageTools} />
              <Button
                className="ml-auto px-4 md:order-3 md:ml-0 md:px-5"
                disabled={untouched || !order.length}
                loading={saving}
                onClick={save}
              >
                Save
              </Button>
            </div>
          </>
        ) : (
          <div className={`${ROW} flex h-14 items-center gap-2 px-2`}>
            <Toolbar label="PDF tools" tools={viewTools} />
            {readOnly && (
              <p className="flex min-w-0 items-center gap-1.5 text-sm text-text-2 md:order-1">
                <ReadOnlyIcon size={16} className="shrink-0" aria-hidden />
                <span className="truncate">{VIEW_ONLY[readOnly]}</span>
              </p>
            )}
            <div className="hidden items-center md:order-2 md:ml-auto md:flex">
              <IconButton
                icon={ZoomOut}
                label="Zoom out"
                onClick={() => viewer.current?.zoomBy(-1)}
              />
              <button
                type="button"
                aria-label={`Zoom ${Math.round(zoom * 100)}%. Reset`}
                title="Reset zoom"
                className="min-h-11 w-14 rounded-xl text-sm text-text-2 tabular-nums hover:bg-surface-2"
                onClick={() => viewer.current?.resetZoom()}
              >
                {Math.round(zoom * 100)}%
              </button>
              <IconButton icon={ZoomIn} label="Zoom in" onClick={() => viewer.current?.zoomBy(1)} />
            </div>
            <button
              type="button"
              aria-label={`Page ${page + 1} of ${count}. Go to page`}
              aria-haspopup="dialog"
              className="ml-auto min-h-11 shrink-0 rounded-xl px-3 text-sm text-text-2 tabular-nums hover:bg-surface-2 active:bg-surface-2 md:order-3 md:ml-0"
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true });
                setJump(String(page + 1));
                show('jump');
              }}
            >
              {page + 1} / {count}
            </button>
          </div>
        )}
      </div>

      <Sheet open={sheet.name === 'jump'} onClose={hide} label="Go to page">
        {sheet.seen.jump && (
          <form key={sheet.seen.jump} className="flex items-center gap-2 p-2" onSubmit={goToPage}>
            <h2 className="sr-only">Go to page</h2>
            <NumberField
              label={`Page, 1 to ${count}`}
              prefix="Page"
              suffix={`of ${count}`}
              value={jump}
              autoFocus
              enterKeyHint="go"
              className="flex-1"
              onChange={setJump}
            />
            <Button type="submit" disabled={!(Number(jump) >= 1)}>
              Go
            </Button>
          </form>
        )}
      </Sheet>
      {sheet.seen.compress && (
        <CompressSheet
          open={sheet.name === 'compress'}
          onClose={hide}
          item={item}
          blob={blob}
          onRefused={refused}
        />
      )}
      {sheet.seen.resize && (
        <ResizeSheet
          open={sheet.name === 'resize'}
          onClose={hide}
          item={item}
          blob={blob}
          pages={pages}
          onRefused={refused}
        />
      )}
      {sheet.seen.images && (
        <ToImagesSheet
          open={sheet.name === 'images'}
          onClose={hide}
          item={item}
          doc={doc}
          current={page}
          selected={ownSelected}
        />
      )}
      {sheet.seen.split && (
        <SplitSheet
          key={sheet.seen.split}
          open={sheet.name === 'split'}
          onClose={hide}
          item={item}
          pages={state.pages}
          selected={positions}
          blobOf={blobOf}
          onRefused={refused}
        />
      )}
      {sheet.seen.add && (
        <AddPagesSheet
          open={sheet.name === 'add'}
          onClose={hide}
          item={item}
          onAdd={(file) => {
            setAdded((list) => [...list, file]);
            // Its place among the sources is the one it was just given.
            dispatch({
              type: 'add',
              source: latest.current.added.length + 1,
              count: file.pages.length,
            });
            latest.current.added = [...latest.current.added, file];
            say(`${file.pages.length} pages added`);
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
      <KindGlyph kind="pdf" />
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

interface LockedProps {
  item: Item;
  wrong: boolean;
  trying: boolean;
  onTry: (password: string) => void;
}

/** A file that opens with a password: asked for here, and never kept. */
function Locked({ item, wrong, trying, onTry }: LockedProps) {
  const [password, setPassword] = useState('');
  const [tried, setTried] = useState('');
  return (
    <form
      className="mx-auto flex w-full max-w-sm flex-1 flex-col items-center justify-center gap-3 p-4 text-center"
      onSubmit={(event) => {
        event.preventDefault();
        if (!password) return;
        setTried(password);
        onTry(password);
      }}
    >
      <KindGlyph kind="pdf" icon={Lock} />
      <p className="max-w-full font-medium [overflow-wrap:anywhere]">{item.name}</p>
      <p className="text-sm text-text-2">This PDF needs its password.</p>
      <TextField
        label="Password"
        type="password"
        placeholder="Password"
        autoComplete="off"
        autoFocus
        value={password}
        // The error is of the password that was tried, not of the one being typed.
        error={wrong && !trying && password === tried ? 'Wrong password.' : undefined}
        className="mt-2 w-full text-left"
        onChange={(event) => setPassword(event.target.value)}
      />
      <Button type="submit" className="w-full" disabled={!password} loading={trying}>
        Open
      </Button>
    </form>
  );
}

type Opened =
  | { status: 'loading' }
  | { status: 'locked'; wrong: boolean }
  | { status: 'open'; doc: PdfDocument }
  | { status: 'failed'; error: PdfError };

function Loader({ item, blob }: { item: Item; blob: Blob }) {
  const [state, setState] = useState<Opened>({ status: 'loading' });
  const [attempt, setAttempt] = useState<{ password?: string; trying: boolean }>({ trying: false });

  useEffect(() => {
    let live = true;
    let mine: PdfDocument | undefined;
    openPdf(blob, attempt.password).then(
      (doc) => {
        if (!live) return doc.destroy();
        mine = doc;
        setState({ status: 'open', doc });
      },
      (error: PdfError) => {
        if (!live) return;
        const locked = error.code === 'password' || error.code === 'wrong-password';
        setState(
          locked
            ? { status: 'locked', wrong: error.code === 'wrong-password' }
            : { status: 'failed', error },
        );
        setAttempt((last) => ({ ...last, trying: false }));
      },
    );
    return () => {
      live = false;
      mine?.destroy();
    };
  }, [blob, attempt.password]);

  if (state.status === 'loading') {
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
  if (state.status === 'failed') return <Problem item={item} message={state.error.message} />;
  if (state.status === 'locked') {
    return (
      <Locked
        item={item}
        wrong={state.wrong}
        trying={attempt.trying}
        onTry={(password) => setAttempt({ password, trying: true })}
      />
    );
  }
  return <Workspace key={item.id} item={item} blob={blob} doc={state.doc} />;
}

/** The PDF screen: the pages to read, to arrange, and the tools that make a new file of them. */
export default function PdfScreen({ item }: { item: Item }) {
  return (
    <WithBlob item={item}>
      {(blob) => (blob ? <Loader item={item} blob={blob} /> : <FileSummary item={item} />)}
    </WithBlob>
  );
}
