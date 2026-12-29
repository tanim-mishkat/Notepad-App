import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Ellipsis,
  FilePlus2,
  FileWarning,
  Highlighter,
  History,
  ImagePlus,
  Images,
  Info,
  LayoutGrid,
  LoaderCircle,
  Lock,
  MoveDiagonal,
  Pencil,
  PencilLine,
  Redo2,
  RotateCw,
  Scissors,
  Search,
  Shapes,
  Shrink,
  Signature,
  TextCursorInput,
  Trash2,
  Type,
  Undo2,
  ZoomIn,
  ZoomOut,
  type LucideIcon,
} from 'lucide-react';
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { navigate } from 'wouter/use-browser-location';
import FileSummary from '../../app/FileSummary';
import { formatBytes } from '../../app/format';
import WithBlob from '../../app/WithBlob';
import type { Item } from '../../db';
import { exportItem, itemHref } from '../../files/actions';
import { errorMessage } from '../../files/errors';
import { setPending } from '../../files/pending';
import ActionList from '../../ui/ActionList';
import Button from '../../ui/Button';
import { COLUMN } from '../../ui/column';
import { useDismissable } from '../../ui/dismiss';
import ErrorText from '../../ui/ErrorText';
import IconButton from '../../ui/IconButton';
import KindGlyph from '../../ui/KindGlyph';
import Sheet from '../../ui/Sheet';
import TextField from '../../ui/TextField';
import { toast } from '../../ui/toast';
import { TopBarSlot } from '../../ui/topBarSlot';
import { useSingleFlight } from '../../ui/useSingleFlight';
import { useWide } from '../../ui/useWide';
import { discardWithUndo, dropDraft, wantedDraft } from '../drafts';
import NumberField from '../image/NumberField';
import { useKeyboardInset } from '../note/useKeyboardInset';
import { blobId } from '../read';
import AddPagesSheet, { type Added } from './AddPagesSheet';
import CompressSheet from './CompressSheet';
import {
  applyMarks,
  assemble,
  fillForm,
  open as openPdf,
  type PdfDocument,
  type PdfError,
} from './engine';
import type { Values } from './fill';
import FillLayer from './FillLayer';
import MarkLayer from './MarkLayer';
import MarkOptions from './MarkOptions';
import { toMarks, type DrawTool, type Placed } from './markup';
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
import SignSheet from './SignSheet';
import SplitSheet from './SplitSheet';
import ToImagesSheet from './ToImagesSheet';
import {
  DISCARDED,
  editedName,
  filledName,
  markedName,
  mergedName,
  refusal,
  VIEW_ONLY,
} from './tools';
import { FillContext, useFill } from './useFill';
import { useFind } from './useFind';
import { MarkupContext, useMarkup } from './useMarkup';
import Viewer, { type ViewerHandle } from './Viewer';

// First in the page, so that Tab reaches it before the pages. A phone shows it last, under
// its thumb; from `md` it is one row above the pages, as on the image screen.
const BAR = 'order-last shrink-0 md:order-none md:border-b md:border-line';
const BAR_INNER = `${COLUMN} md:flex md:min-h-14 md:items-center md:gap-2 md:px-2`;
const ROW = 'border-t border-line pb-[env(safe-area-inset-bottom)] md:contents';
const STEPS: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1 };
/** The places where a file is changed. Only one holds unsaved changes at a time. */
type Edits = 'pages' | 'markup' | 'fill';
type Mode = 'view' | Edits;

/**
 * What is said of changes that are not saved yet: in the bar, in the file's menu, and on
 * the way back to where they are saved.
 */
const PENDING: Record<Edits, { notice: string; menu: string; tool: string }> = {
  pages: {
    notice: 'Unsaved page changes',
    menu: 'Save page changes to share or export.',
    tool: 'Pages',
  },
  markup: {
    notice: 'Unsaved marks',
    menu: 'Save your marks to share or export.',
    tool: 'Mark up',
  },
  fill: {
    notice: 'Unsaved answers',
    menu: 'Save your answers to share or export.',
    tool: 'Fill',
  },
};
const ENTERED: Record<Edits, string> = {
  pages: 'Arranging pages',
  markup: 'Marking up',
  fill: 'Filling in the form',
};

/** What was left unsaved: an arrangement with the files its added pages come from, marks, or answers. */
type Draft =
  | { kind: 'pages'; state: OrganiseState; added: Added[] }
  | { kind: 'markup'; marks: Placed[] }
  | { kind: 'fill'; values: Values };

interface Tool {
  label: string;
  /** One word under the icon, where the bar names its tools. */
  word?: string;
  icon: LucideIcon;
  run: () => void;
  popup?: boolean;
  pressed?: boolean;
  off?: boolean;
}

// As tall as its bar: the focus ring is drawn inside, where nothing next to it covers it.
const NAMED =
  'flex h-14 min-w-0 flex-col items-center justify-center gap-0.5 rounded-xl text-text-2 -outline-offset-2 transition hover:bg-surface-2 hover:text-text active:scale-[0.97] active:bg-surface-2 aria-disabled:opacity-40 aria-pressed:text-accent';

/** One tab stop; arrows move between the tools. With `named`, each says what it is. */
function Toolbar({
  label,
  tools,
  named,
  spread,
}: {
  label: string;
  tools: Tool[];
  named?: boolean;
  /** Icons that fill the row of a phone between them. */
  spread?: boolean;
}) {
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
    <div
      ref={bar}
      role="toolbar"
      aria-label={label}
      onKeyDown={move}
      // Several named tools share the bar's width; one alone is only as wide as itself.
      className={`flex min-w-0 ${named && tools.length > 1 ? 'flex-1 md:flex-none' : ''} ${spread ? 'flex-1 justify-between md:flex-none md:justify-start' : ''}`}
    >
      {tools.map(({ label, word, icon: Icon, run, popup, pressed, off }, index) => {
        const common = {
          'data-tool': label,
          'aria-haspopup': popup ? ('dialog' as const) : undefined,
          'aria-pressed': pressed,
          'aria-disabled': off || undefined,
          tabIndex: index === at ? 0 : -1,
          onFocus: () => setCurrent(index),
          onClick: (event: MouseEvent<HTMLButtonElement>) => {
            // Safari does not focus clicked buttons; a sheet returns focus here.
            event.currentTarget.focus({ preventScroll: true });
            if (!off) run();
          },
        };
        return named ? (
          <button
            key={label}
            type="button"
            aria-label={label}
            className={`${NAMED} ${tools.length > 1 ? 'flex-1 md:w-20 md:flex-none' : 'w-16'}`}
            {...common}
          >
            <Icon size={22} aria-hidden />
            <span className="max-w-full truncate text-xs leading-4">{word ?? label}</span>
          </button>
        ) : (
          <IconButton
            key={label}
            icon={Icon}
            label={label}
            className="aria-disabled:opacity-40 aria-pressed:bg-accent/15 aria-pressed:text-accent"
            {...common}
          />
        );
      })}
    </div>
  );
}

interface Held {
  state: OrganiseState;
  added: Added[];
  marks: Placed[];
  values: Values;
}

/** What leaving now would lose: as it is kept for coming back, and what it is made of. */
function unsavedOf({
  state,
  added,
  marks,
  values,
}: Held): { draft: Draft; of: unknown } | undefined {
  if (!isUntouched(state)) return { draft: { kind: 'pages', state, added }, of: state.pages };
  if (marks.length) return { draft: { kind: 'markup', marks }, of: marks };
  if (Object.keys(values).length) return { draft: { kind: 'fill', values }, of: values };
  return undefined;
}

/** One line about the file, over its pages. */
function Strip({ children }: { children: ReactNode }) {
  return (
    <div className="shrink-0 border-b border-line">
      <p className={`${COLUMN} flex items-start gap-2 px-4 py-2 text-sm text-text-2`}>
        <Info size={16} className="mt-0.5 shrink-0" aria-hidden />
        <span>{children}</span>
      </p>
    </div>
  );
}

interface WorkspaceProps {
  item: Item;
  blob: Blob;
  doc: PdfDocument;
}

type SheetName = 'compress' | 'resize' | 'images' | 'split' | 'add' | 'jump' | 'more' | 'sign';

function Workspace({ item, blob, doc }: WorkspaceProps) {
  const { pages } = doc.info;
  const count = pages.length;
  // Known of some files at once; of a damaged one only when a write is turned down.
  const [readOnly, setReadOnly] = useState<string | undefined>(doc.info.readOnly);
  const [draft] = useState(() =>
    wantedDraft<Draft>(item.id, blob, (left) =>
      left.kind === 'pages'
        ? left.state.first.length === count
        : left.kind !== 'markup' || left.marks.every((mark) => mark.page < count),
    ),
  );
  const [state, dispatch] = useReducer(organiseReducer, count, (n) =>
    draft?.kind === 'pages' ? draft.state : initialPages(n),
  );
  const [added, setAdded] = useState<Added[]>(() => (draft?.kind === 'pages' ? draft.added : []));
  // What is brought back is shown where it was made.
  const [mode, setMode] = useState<Mode>(draft?.kind ?? 'view');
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
  const wide = useWide();
  const viewer = useRef<ViewerHandle>(null);
  const arranging = mode === 'pages';
  const marking = mode === 'markup';
  const answering = mode === 'fill';
  const keyboard = useKeyboardInset();

  const find = useFind(doc, finding ? query : '', () => viewer.current?.page() ?? 0);

  const show = (name: SheetName) =>
    setSheet(({ seen }) => ({ name, seen: { ...seen, [name]: (seen[name] ?? 0) + 1 } }));
  const hide = () => setSheet(({ seen }) => ({ seen }));

  // A live region speaks only when its text changes: the same words twice differ by a space.
  const say = (text: string) => setSaid((last) => (last === text ? `${text}\u00a0` : text));
  const marks = useMarkup({
    initial: draft?.kind === 'markup' ? draft.marks : undefined,
    busy: saving,
    say,
    where: () => viewer.current?.centre(),
    pages,
    onChange: () => setProblem(''),
  });
  const filling = useFill({
    blob,
    has: doc.info.hasForm && !readOnly,
    initial: draft?.kind === 'fill' ? draft.values : undefined,
    busy: saving,
    goTo: (page) => viewer.current?.goTo(page),
    onRefused: (error) => void refused(error),
    onChange: () => setProblem(''),
  });
  const act = (action: OrganiseAction, done?: string) => {
    // What is being written is not changed under the write.
    if (saving) return;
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
    marks: marks.state.marks,
    values: filling.values,
    mode,
    here: false,
    saving: false,
    /** What the file last saved was made of. */
    delivered: undefined as unknown,
  });
  useEffect(() => {
    const [made, values] = [marks.state.marks, filling.values];
    Object.assign(latest.current, { item, blob, state, added, marks: made, values, mode });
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
  const marked = marks.state.marks.length > 0;

  // The stored file is not what is shown until that is saved: while it is not, nothing
  // but Save may hand the file on or make another of it. Which place holds the changes.
  const edits: Edits | undefined = readOnly
    ? undefined
    : !untouched
      ? 'pages'
      : marked
        ? 'markup'
        : filling.changed
          ? 'fill'
          : undefined;
  useEffect(() => {
    setPending(item.id, edits && PENDING[edits].menu);
    return () => setPending(item.id, undefined);
  }, [item.id, edits]);

  const unsaved = () => unsavedOf(latest.current);
  /** Edits that are left behind are kept for the session, and said to be. */
  const discard = () => {
    const lost = unsaved();
    if (lost) void discardWithUndo(latest.current.item, lost.draft, latest.current.blob);
  };
  const dropped = useRef(discard);
  useEffect(() => {
    dropped.current = discard;
  });
  useEffect(() => {
    const now = latest.current;
    now.here = true;
    dropDraft(now.item.id);
    return () => {
      now.here = false;
      // Development mounts twice: only a screen that stays gone was left.
      queueMicrotask(() => {
        const lost = unsavedOf(now);
        // What was saved as it is now was not discarded; a save still running says how it ends.
        if (now.here || now.saving || !lost || now.delivered === lost.of) return;
        dropped.current();
      });
    };
  }, []);

  // Where focus goes when the bar it was in is replaced: to the tool that led there.
  const root = useRef<HTMLDivElement>(null);
  const focusNext = useRef<string>(undefined);

  /**
   * A write the file itself turns down is turned down whatever is asked next: the file is
   * for viewing only. What was arranged of it can never be saved, so it is let go, with no
   * Undo that could not help. Says whether the file was the one refused.
   */
  async function refused(error: unknown): Promise<boolean> {
    if (!refusal(error)) return false;
    // With pages of other files, the one turned down may be one of those: this one is asked.
    const why = latest.current.added.length
      ? await assemble([blob], [{ source: 0, page: 0 }]).then(() => undefined, refusal)
      : refusal(error);
    if (!why) return false;
    const { here, mode } = latest.current;
    const changed = !!unsaved();
    if (changed) toast(DISCARDED[why]!);
    else if (here && mode !== 'view') toast(VIEW_ONLY[why]!);
    // At once, for whoever asks before the screen is drawn again.
    Object.assign(latest.current, { state: initialPages(count), marks: [], values: {} });
    if (!here) return true;
    setReadOnly(why);
    dispatch({ type: 'reset' });
    marks.reset();
    filling.reset();
    setProblem('');
    setMode('view');
    // A sheet of the pages goes with them; one of the file says for itself what went wrong.
    setSheet((now) => (now.name === 'split' || now.name === 'sign' ? { seen: now.seen } : now));
    if (changed || mode !== 'view') focusNext.current = 'Find';
    return true;
  }

  /** Writes a new file beside this one and goes to it. `of` is what it is made of. */
  async function write(of: unknown, make: () => Promise<Blob>, name: string) {
    if (saving || latest.current.saving || readOnly) return;
    latest.current.saving = true;
    setSaving(true);
    setProblem('');
    try {
      const created = await savePdfBeside(item, await make(), name);
      toast('Saved');
      latest.current.delivered = of;
      // Whoever left meanwhile stays where they went.
      if (!latest.current.here) return;
      // The result takes the place of the screen it was made on; Back still leads out of it.
      navigate(itemHref(created), { replace: true, state: history.state });
    } catch (error) {
      if (await refused(error)) return;
      // Left meanwhile: the edits were not saved after all, and are not lost without a word.
      if (!latest.current.here) return discard();
      setProblem(errorMessage(error, 'Could not save. Try again.'));
    } finally {
      latest.current.saving = false;
      if (latest.current.here) setSaving(false);
    }
  }

  function save() {
    if (untouched || !state.pages.length) return;
    const wanted = toAssemble(state.pages);
    const name = wanted.sources.some((source) => source > 0) ? mergedName : editedName;
    void write(
      state.pages,
      () => assemble(wanted.sources.map(blobOf), wanted.pages),
      name(item.name),
    );
  }

  function saveMarks() {
    // Text still being typed is part of what is saved.
    marks.commit();
    const made = marks.current();
    const wanted = toMarks(made);
    if (!wanted.length) return;
    // A form's fields are drawn over the page: a mark shows on them only once they are part of it.
    const flatten = doc.info.hasForm;
    void write(made, () => applyMarks(blob, wanted, { flatten }), markedName(item.name));
  }

  function saveAnswers() {
    const { values } = filling;
    if (!filling.changed) return;
    void write(values, () => fillForm(blob, values), filledName(item.name));
  }

  useEffect(() => {
    const tool = focusNext.current;
    if (!tool) return;
    focusNext.current = undefined;
    const find = (name: string) =>
      root.current?.querySelector<HTMLElement>(`[data-tool="${name}"]`);
    (find(tool) ?? find('Find'))?.focus({ preventScroll: true });
  });

  const closeFind = () => {
    if (!finding) return;
    setFinding(false);
    setQuery('');
    focusNext.current = 'Find';
  };
  const enter = (place: Edits) => {
    closeFind();
    setMode(place);
    say(ENTERED[place]);
    focusNext.current = PENDING[place].tool;
  };
  const enterPages = () => enter('pages');
  /** Back to reading. What was changed stays as it is, to be saved or come back to. */
  const leave = () => {
    if (mode === 'view') return;
    // What is in hand is put down: text is kept as typed.
    marks.choose();
    setMode('view');
    say('Viewing');
    focusNext.current = PENDING[mode].tool;
  };
  const none = chosen.length === 0;
  const deselect = () => marks.act({ type: 'select' });
  // Back and Escape close what is nearest: a sheet (its own), the search; text being typed,
  // the selection, the tool in hand, then the place itself; only after that do they leave.
  const back = arranging
    ? none
      ? leave
      : () => act({ type: 'clear' })
    : marking
      ? marks.editing
        ? marks.commit
        : marks.selected
          ? deselect
          : marks.tool
            ? () => marks.choose()
            : leave
      : answering
        ? leave
        : closeFind;
  useDismissable(mode !== 'view', leave);
  useDismissable(arranging && !none, () => act({ type: 'clear' }));
  useDismissable(marking && !!marks.tool, () => marks.choose());
  useDismissable(marking && !!marks.selected, deselect);
  useDismissable(marking && !!marks.editing, marks.commit);
  useDismissable(finding && mode === 'view', closeFind);

  const onKey = (event: globalThis.KeyboardEvent) => {
    if (document.querySelector('dialog[open]')) return;
    const target = event.target as HTMLElement;
    if (target.matches?.('input, textarea')) {
      // Out of a field first; the next Escape leaves the form.
      if (event.key === 'Escape' && target.matches('.pdf-field')) target.blur();
      return;
    }
    if (event.key === 'Escape') back();
    const command = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (!command || (key !== 'z' && key !== 'y') || !(arranging || marking)) return;
    event.preventDefault();
    const redo = key === 'y' || event.shiftKey;
    if (marking) marks.act({ type: redo ? 'redo' : 'undo' }, redo ? 'Redone' : 'Undone');
    else if (!redo) act({ type: 'undo' }, 'Undone');
  };
  const keys = useRef(onKey);
  useEffect(() => {
    keys.current = onKey;
  });
  useEffect(() => {
    const listen = (event: globalThis.KeyboardEvent) => keys.current(event);
    window.addEventListener('keydown', listen);
    return () => window.removeEventListener('keydown', listen);
  }, []);

  // The field being typed in is kept in view above the keyboard, once the pages have
  // settled into the room that is left.
  useEffect(() => {
    if (!keyboard) return;
    const timer = setTimeout(() => {
      const active = document.activeElement;
      if (!(active instanceof HTMLElement) || !root.current?.contains(active)) return;
      if (active.matches('.pdf-field, .pdf-mark-edit')) {
        active.scrollIntoView({ block: 'center', inline: 'nearest' });
      }
    }, 80);
    return () => clearTimeout(timer);
  }, [keyboard]);

  const onFind = useCallback(() => {
    setMode('view');
    setFinding(true);
  }, []);

  const pagesTool: Tool = {
    label: 'Pages',
    icon: LayoutGrid,
    pressed: arranging,
    run: () => (arranging ? leave() : enterPages()),
  };
  const markTool: Tool = {
    label: 'Mark up',
    icon: PencilLine,
    pressed: marking,
    run: () => (marking ? leave() : enter('markup')),
  };
  const fillTool: Tool = {
    label: 'Fill',
    icon: TextCursorInput,
    pressed: answering,
    // Until the form is read, it is not known whether it can be filled in here.
    off: filling.form === undefined,
    run: () => (answering ? leave() : enter('fill')),
  };
  // A form that cannot be filled in here, or that has nothing to fill in, has no such tool.
  const hasFill = doc.info.hasForm && (filling.form === undefined || filling.count > 0);
  // Tools that make another file of this one. A phone keeps them behind one button.
  const fileTools: Tool[] = [
    { label: 'Compress', icon: Shrink, run: () => show('compress'), popup: true },
    {
      label: 'Resize pages',
      word: 'Resize',
      icon: MoveDiagonal,
      run: () => show('resize'),
      popup: true,
    },
    {
      label: 'Save as images',
      word: 'Images',
      icon: Images,
      run: () => show('images'),
      popup: true,
    },
  ];
  const viewTools: Tool[] = [
    {
      label: 'Find',
      icon: Search,
      run: () => (finding ? closeFind() : setFinding(true)),
      pressed: finding,
    },
    // A file that cannot be changed has no tools; one with unsaved changes has none
    // that would work on the file as it was.
    ...(readOnly || edits
      ? []
      : [
          pagesTool,
          markTool,
          ...(hasFill ? [fillTool] : []),
          ...(wide
            ? fileTools
            : [{ label: 'More', icon: Ellipsis, run: () => show('more'), popup: true }]),
        ]),
  ];
  const pick = (tool: DrawTool, label: string, icon: LucideIcon): Tool => ({
    label,
    icon,
    pressed: marks.tool === tool,
    run: () => marks.choose(tool),
    off: saving,
  });
  const markTools: Tool[] = [
    markTool,
    pick('text', 'Text', Type),
    pick('draw', 'Draw', Pencil),
    pick('highlight', 'Highlight', Highlighter),
    pick('shape', 'Shape', Shapes),
    { label: 'Image', icon: ImagePlus, run: () => void marks.addPicture(), off: saving },
    { label: 'Sign', icon: Signature, run: () => show('sign'), popup: true, off: saving },
  ];
  const fillTools: Tool[] = [
    fillTool,
    {
      label: 'Previous field',
      icon: ArrowUp,
      run: () => filling.go(filling.current, -1),
      off: filling.at === 0,
    },
    {
      label: 'Next field',
      icon: ArrowDown,
      run: () => filling.go(filling.current, 1),
      off: filling.at === filling.count - 1,
    },
  ];
  const pageTools: Tool[] = [
    pagesTool,
    ...(none
      ? [
          { label: 'Add pages', icon: FilePlus2, run: () => show('add'), popup: true, off: saving },
          {
            label: 'Split',
            icon: Scissors,
            run: () => show('split'),
            popup: true,
            off: saving || order.length < 2,
          },
        ]
      : [
          {
            label: 'Rotate',
            icon: RotateCw,
            run: () => act({ type: 'rotate', keys: chosen }, 'Rotated'),
            off: saving,
          },
          // Split keeps the place it has with nothing selected.
          { label: 'Split', icon: Scissors, run: () => show('split'), popup: true, off: saving },
          {
            label: 'Delete',
            icon: Trash2,
            run: () => act({ type: 'delete', keys: chosen }, 'Deleted'),
            off: saving,
          },
          {
            label: 'Move earlier',
            icon: ArrowLeft,
            run: () => act({ type: 'nudge', keys: chosen, by: -1 }, 'Moved'),
            off: saving || (positions[0] === 0 && positions.at(-1) === positions.length - 1),
          },
          {
            label: 'Move later',
            icon: ArrowRight,
            run: () => act({ type: 'nudge', keys: chosen, by: 1 }, 'Moved'),
            off:
              saving ||
              (positions.at(-1) === order.length - 1 &&
                positions[0] === order.length - positions.length),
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
  // A row of its own on a phone; from `md` between the tools and Save, and there in the
  // page too, so that Tab goes the way the eye does.
  const counted = (
    <div className="flex min-h-10 items-center gap-2 pr-2 pl-4 md:ml-auto md:px-0">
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
  );
  const ReadOnlyIcon = readOnly === 'protected' ? Lock : FileWarning;
  // Text still being typed counts: Save takes it as it is.
  const typed = marks.editing?.id === undefined && !!marks.editing?.text.trim();
  const made = toMarks(marks.state.marks).length + (typed ? 1 : 0);
  const markOptions = problem ? (
    <ErrorText className="min-w-0 flex-1 px-2">{problem}</ErrorText>
  ) : (
    <MarkOptions
      options={marks.options}
      hint={made ? `${made} ${made === 1 ? 'mark' : 'marks'}` : 'No marks yet'}
      busy={saving}
      onColour={marks.setColour}
      onWeight={marks.setWeight}
      onShape={marks.setShape}
      onDelete={() =>
        marks.selected && marks.act({ type: 'remove', id: marks.selected.id }, 'Deleted')
      }
    />
  );
  const markSave = (
    <Button className="shrink-0 px-4 md:px-5" disabled={!made} loading={saving} onClick={saveMarks}>
      Save
    </Button>
  );
  const markValue = { ...marks.markup, live: marking && !saving };
  const fillValue = useMemo(
    () => ({ ...filling.fill, live: answering && !saving }),
    [filling.fill, answering, saving],
  );
  // What is not saved is still shown on the pages while they are only read.
  const layer =
    answering || filling.changed ? FillLayer : marking || marked ? MarkLayer : undefined;
  return (
    <div
      ref={root}
      className="flex min-h-0 flex-1 flex-col"
      // The bar and the pages stay above the keyboard while something is typed on a page.
      style={{ paddingBottom: marking || answering ? keyboard : undefined }}
    >
      {slot &&
        createPortal(
          arranging ? (
            <>
              {!untouched && state.past.length > 1 && (
                <IconButton
                  icon={History}
                  label="Reset"
                  aria-disabled={saving || undefined}
                  className="aria-disabled:opacity-40"
                  onClick={() => act({ type: 'reset' }, 'Reset')}
                />
              )}
              <IconButton
                icon={Undo2}
                label="Undo"
                aria-disabled={saving || !state.past.length || undefined}
                className="aria-disabled:opacity-40"
                onClick={() => act({ type: 'undo' }, 'Undone')}
              />
            </>
          ) : marking ? (
            <>
              <IconButton
                icon={Undo2}
                label="Undo"
                aria-disabled={saving || !marks.state.past.length || undefined}
                className="aria-disabled:opacity-40"
                onClick={() => marks.act({ type: 'undo' }, 'Undone')}
              />
              <IconButton
                icon={Redo2}
                label="Redo"
                aria-disabled={saving || !marks.state.future.length || undefined}
                className="aria-disabled:opacity-40"
                onClick={() => marks.act({ type: 'redo' }, 'Redone')}
              />
            </>
          ) : (
            <button
              type="button"
              aria-label={`Page ${page + 1} of ${count}. Go to page`}
              aria-haspopup="dialog"
              className="min-h-11 shrink-0 rounded-xl px-3 text-sm text-text-2 tabular-nums hover:bg-surface-2 active:bg-surface-2"
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true });
                setJump(String(page + 1));
                show('jump');
              }}
            >
              {page + 1} / {count}
            </button>
          ),
          slot,
        )}

      <div className={BAR}>
        <div className={BAR_INNER}>
          {arranging ? (
            <>
              {!wide && counted}
              <div className={`${ROW} flex h-14 items-center gap-2 px-2`}>
                <Toolbar label="Page tools" tools={pageTools} />
                {wide && counted}
                <Button
                  className="ml-auto px-4 md:ml-0 md:px-5"
                  disabled={untouched || !!readOnly || !order.length}
                  loading={saving}
                  onClick={save}
                >
                  Save
                </Button>
              </div>
            </>
          ) : marking ? (
            <>
              {!wide && (
                <div className="flex min-h-11 items-center gap-2 px-2">
                  {markOptions}
                  {markSave}
                </div>
              )}
              <div className={`${ROW} flex h-14 items-center gap-2 px-2`}>
                <Toolbar label="Mark-up tools" tools={markTools} spread />
                {wide && markOptions}
                {wide && markSave}
              </div>
            </>
          ) : answering ? (
            <>
              {!wide && problem && (
                <div className="flex min-h-10 items-center px-4">
                  <ErrorText>{problem}</ErrorText>
                </div>
              )}
              <div className={`${ROW} flex h-14 items-center gap-2 px-2`}>
                <Toolbar label="Form tools" tools={fillTools} />
                {wide && problem ? (
                  <ErrorText className="min-w-0 flex-1">{problem}</ErrorText>
                ) : (
                  <p className="min-w-0 flex-1 truncate px-1 text-sm text-text-2 tabular-nums">
                    {filling.at >= 0
                      ? `${filling.at + 1} of ${filling.count}`
                      : `${filling.count} ${filling.count === 1 ? 'field' : 'fields'}`}
                  </p>
                )}
                <Button
                  className="shrink-0 px-4 md:px-5"
                  disabled={!filling.changed}
                  loading={saving}
                  onClick={saveAnswers}
                >
                  Save
                </Button>
              </div>
            </>
          ) : (
            <div className={`${ROW} flex h-14 items-center gap-2 px-2`}>
              <Toolbar label="PDF tools" tools={viewTools} named />
              {readOnly ? (
                <p className="flex min-w-0 flex-1 items-center gap-1.5 text-sm text-text-2">
                  <ReadOnlyIcon size={16} className="shrink-0" aria-hidden />
                  <span className="truncate">{VIEW_ONLY[readOnly]}</span>
                </p>
              ) : (
                edits && (
                  <>
                    <p className="flex min-w-0 flex-1 items-center gap-1.5 text-sm text-text-2">
                      <PencilLine size={16} className="shrink-0" aria-hidden />
                      <span className="truncate">{PENDING[edits].notice}</span>
                    </p>
                    {/* Where they are saved or undone. */}
                    <Button
                      variant="secondary"
                      data-tool={PENDING[edits].tool}
                      className="shrink-0 px-4"
                      onClick={() => enter(edits)}
                    >
                      {PENDING[edits].tool}
                    </Button>
                  </>
                )
              )}
              <div className="hidden items-center md:ml-auto md:flex">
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
                <IconButton
                  icon={ZoomIn}
                  label="Zoom in"
                  onClick={() => viewer.current?.zoomBy(1)}
                />
              </div>
            </div>
          )}
        </div>
      </div>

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

      {mode === 'view' && !readOnly && filling.form === 'xfa' && (
        <Strip>This kind of PDF form is not supported.</Strip>
      )}
      {marking && doc.info.hasForm && filling.form !== 'xfa' && (
        <Strip>The saved copy's form can't be filled in.</Strip>
      )}

      <div className={`min-h-0 flex-1 flex-col ${arranging ? 'hidden' : 'flex'}`}>
        <MarkupContext value={markValue}>
          <FillContext value={fillValue}>
            <Viewer
              ref={viewer}
              doc={doc}
              name={item.name}
              active={!arranging}
              hits={finding ? find.pages : undefined}
              current={finding ? find.current : null}
              asked={find.asked}
              onPage={setPage}
              onZoom={setZoom}
              onFind={onFind}
              layer={layer}
            />
          </FillContext>
        </MarkupContext>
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
      <Sheet open={sheet.name === 'more'} onClose={hide} label="More tools">
        {sheet.seen.more && (
          <ActionList
            actions={fileTools.map(({ label, icon, run }) => ({ label, icon, onClick: run }))}
          />
        )}
      </Sheet>
      {sheet.seen.sign && (
        <SignSheet
          key={sheet.seen.sign}
          open={sheet.name === 'sign'}
          onClose={hide}
          onPlace={marks.addSignature}
        />
      )}
      {sheet.seen.compress && (
        <CompressSheet
          open={sheet.name === 'compress'}
          onClose={hide}
          item={item}
          blob={blob}
          onRefused={(error) => void refused(error)}
        />
      )}
      {sheet.seen.resize && (
        <ResizeSheet
          open={sheet.name === 'resize'}
          onClose={hide}
          item={item}
          blob={blob}
          pages={pages}
          onRefused={(error) => void refused(error)}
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
          onRefused={(error) => void refused(error)}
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
  // A new object each try: the same password entered twice is still tried twice.
  const [attempt, setAttempt] = useState<{ password?: string }>({});
  const [trying, setTrying] = useState(false);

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
        setTrying(false);
      },
    );
    return () => {
      live = false;
      mine?.destroy();
    };
  }, [blob, attempt]);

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
        trying={trying}
        onTry={(password) => {
          setTrying(true);
          setAttempt({ password });
        }}
      />
    );
  }
  return <Workspace item={item} blob={blob} doc={state.doc} />;
}

/** The PDF screen: the pages to read, to arrange, and the tools that make a new file of them. */
export default function PdfScreen({ item }: { item: Item }) {
  return (
    <WithBlob item={item}>
      {(blob) =>
        // Other bytes are another document: nothing of the one before is kept for them.
        blob ? <Loader key={blobId(blob)} item={item} blob={blob} /> : <FileSummary item={item} />
      }
    </WithBlob>
  );
}
