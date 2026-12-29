import {
  FileOutput,
  LoaderCircle,
  Lock,
  PenLine,
  Search,
  ZoomIn,
  ZoomOut,
  type LucideIcon,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ButtonHTMLAttributes } from 'react';
import { formatBytes } from '../../app/format';
import WithBlob from '../../app/WithBlob';
import { formatLabel, formatOf, targetsFor } from '../../convert/registry';
import { kindFromFile, type Item } from '../../db';
import { exportAs, exportItem, saveAsNote } from '../../files/actions';
import ActionList, { type Action } from '../../ui/ActionList';
import Button from '../../ui/Button';
import { useDismissable } from '../../ui/dismiss';
import ErrorText from '../../ui/ErrorText';
import IconButton from '../../ui/IconButton';
import KindGlyph from '../../ui/KindGlyph';
import Sheet from '../../ui/Sheet';
import { useSingleFlight } from '../../ui/useSingleFlight';
import SearchBar from '../pdf/SearchBar';
import './doc.css';
import DocView, { type DocViewHandle } from './DocView';
import type { DocError } from './errors';
import { NO_BYTES, noticeOf, type Notice } from './notice';
import { readDoc, type Parsed } from './render';
import { useDocFind } from './useDocFind';

// The tools sit under the sheets on a phone; from `md` they are one row above them.
const BAR =
  'shrink-0 md:order-first md:flex md:min-h-14 md:items-center md:gap-2 md:border-b md:border-line md:px-2';
const ROW = 'flex border-t border-line pb-[env(safe-area-inset-bottom)] md:contents';

/** What a note keeps of a Word file, said once, where the note is asked for. */
export const EDIT_NOTE =
  'Text, headings, lists, tables and links are kept. Layout, fonts and pictures are not. The Word file stays as it is.';

type ToolProps = ButtonHTMLAttributes<HTMLButtonElement> & { icon: LucideIcon; label: string };

/** A tool of the bar: its icon over its one word, or beside it where there is room. */
function Tool({ icon: Icon, label, ...rest }: ToolProps) {
  return (
    <button
      type="button"
      className="flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl text-xs text-text transition hover:bg-surface-2 active:bg-surface-2 aria-pressed:text-accent md:min-h-11 md:flex-none md:flex-row md:gap-2 md:px-3 md:text-sm"
      {...rest}
    >
      <Icon size={22} aria-hidden />
      {label}
    </button>
  );
}

interface WorkspaceProps {
  item: Item;
  doc: Parsed;
  onEnd: (why: 'empty' | DocError) => void;
}

function Workspace({ item, doc, onEnd }: WorkspaceProps) {
  const viewer = useRef<DocViewHandle>(null);
  const [zoom, setZoom] = useState(1);
  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState('');
  const [sheet, setSheet] = useState<'edit' | 'export'>();
  const [editing, setEditing] = useState(false);
  const once = useSingleFlight();
  const find = useDocFind(viewer, finding ? query : '');

  const hide = () => setSheet(undefined);
  const closeFind = useCallback(() => {
    setFinding(false);
    setQuery('');
  }, []);
  const onFind = useCallback(() => setFinding(true), []);
  // Back closes the search before it leaves the document.
  useDismissable(finding, closeFind);

  const format = formatOf(item.name);
  const targets = targetsFor(format);
  const editable = targets.includes('md');
  const exports: Action[] = [
    {
      label: formatLabel(format),
      hint: 'Original',
      kind: item.kind,
      onClick: () => exportItem(item.id, 'save').then(hide),
    },
    ...targets.map((to) => ({
      label: formatLabel(to),
      kind: kindFromFile(`x.${to}`),
      onClick: () => exportAs(item.id, to).then(hide),
    })),
  ];

  const edit = () =>
    once(async () => {
      setEditing(true);
      // Opens the note it makes; says so itself when it cannot.
      await saveAsNote(item.id);
      setEditing(false);
      hide();
    });

  // Safari does not focus clicked buttons; a sheet returns focus to the one that opened it.
  const open = (name: 'edit' | 'export') => (event: { currentTarget: HTMLElement }) => {
    event.currentTarget.focus({ preventScroll: true });
    setSheet(name);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {finding && (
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

      <DocView
        ref={viewer}
        doc={doc}
        name={item.name}
        found={finding ? find.found : null}
        onZoom={setZoom}
        onFind={onFind}
        onEscape={closeFind}
        onEnd={onEnd}
      />

      <div className={BAR}>
        <div className={ROW}>
          <Tool
            icon={Search}
            label="Find"
            aria-pressed={finding}
            onClick={() => (finding ? closeFind() : setFinding(true))}
          />
          {editable && (
            <Tool icon={PenLine} label="Edit" aria-haspopup="dialog" onClick={open('edit')} />
          )}
          <Tool icon={FileOutput} label="Export" aria-haspopup="dialog" onClick={open('export')} />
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
            <IconButton icon={ZoomIn} label="Zoom in" onClick={() => viewer.current?.zoomBy(1)} />
          </div>
        </div>
      </div>

      {editable && (
        <Sheet open={sheet === 'edit'} onClose={hide} label="Edit as a note">
          <div className="flex flex-col gap-3 p-2">
            <h2 className="font-semibold">Edit as a note</h2>
            <p className="text-sm text-text-2">{EDIT_NOTE}</p>
            <Button className="mt-1" loading={editing} onClick={edit}>
              Edit
            </Button>
          </div>
        </Sheet>
      )}
      <Sheet open={sheet === 'export'} onClose={hide} label="Export">
        <h2 className="sr-only">Export</h2>
        <ActionList actions={exports} />
      </Sheet>
    </div>
  );
}

/** For a file that is not shown: why, in one line, and the original still leaves as it is. */
function NoticeView({ item, notice }: { item: Item; notice: Notice }) {
  const once = useSingleFlight();
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-center">
      <KindGlyph kind="doc" icon={notice.locked ? Lock : undefined} />
      <p className="max-w-full font-medium [overflow-wrap:anywhere]">{item.name}</p>
      <p className="text-sm text-text-3 tabular-nums">{formatBytes(item.size)}</p>
      {notice.problem ? (
        <ErrorText>{notice.message}</ErrorText>
      ) : (
        <p className="text-sm text-text-2">{notice.message}</p>
      )}
      <div className="mt-3 flex gap-3">
        <Button disabled={!item.size} onClick={() => once(() => exportItem(item.id, 'share'))}>
          Share
        </Button>
        <Button
          variant="secondary"
          disabled={!item.size}
          onClick={() => once(() => exportItem(item.id, 'save'))}
        >
          Save copy
        </Button>
      </div>
    </div>
  );
}

type Opened =
  | { status: 'loading' }
  | { status: 'open'; doc: Parsed }
  | { status: 'ended'; why: 'empty' | DocError };

function Loader({ item, blob }: { item: Item; blob: Blob }) {
  const [state, setState] = useState<Opened>({ status: 'loading' });
  const onEnd = useCallback((why: 'empty' | DocError) => setState({ status: 'ended', why }), []);

  useEffect(() => {
    let live = true;
    readDoc(blob).then(
      (doc) => live && setState({ status: 'open', doc }),
      (error: DocError) => live && onEnd(error),
    );
    return () => {
      live = false;
    };
  }, [blob, onEnd]);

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
  if (state.status === 'ended') {
    return <NoticeView item={item} notice={noticeOf(state.why, item.name)} />;
  }
  return <Workspace item={item} doc={state.doc} onEnd={onEnd} />;
}

/** The Word screen: the document as it would print, to read, to search and to pass on. */
export default function DocScreen({ item }: { item: Item }) {
  return (
    <WithBlob item={item}>
      {(blob) =>
        blob ? (
          <Loader item={item} blob={blob} />
        ) : (
          <NoticeView item={item} notice={{ message: NO_BYTES, problem: false }} />
        )
      }
    </WithBlob>
  );
}
