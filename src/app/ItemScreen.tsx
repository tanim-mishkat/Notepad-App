import { useLiveQuery } from 'dexie-react-hooks';
import { Ellipsis } from 'lucide-react';
import { lazy, Suspense, useState, type ComponentType } from 'react';
import { Redirect } from 'wouter';
import { getItem, type Item, type Kind } from '../db';
import { openSheet, useActionsOpen } from '../files/sheetStore';
import { anchorFrom } from '../ui/anchor';
import { COLUMN } from '../ui/column';
import EmptyState from '../ui/EmptyState';
import IconButton from '../ui/IconButton';
import TopBar from '../ui/TopBar';
import { TopBarSlot } from '../ui/topBarSlot';

const NoteEditor = lazy(() => import('../editors/note/NoteEditor'));
const ImageScreen = lazy(() => import('../editors/image/ImageScreen'));
const PdfScreen = lazy(() => import('../editors/pdf/PdfScreen'));
const FileSummary = lazy(() => import('./FileSummary'));

function FolderRedirect({ item }: { item: Item }) {
  return <Redirect to={`/files/${item.id}`} replace />;
}

/** One viewer per kind; editors replace entries here. */
const VIEWERS: Record<Kind, ComponentType<{ item: Item }>> = {
  folder: FolderRedirect,
  note: NoteEditor,
  image: ImageScreen,
  pdf: PdfScreen,
  doc: FileSummary,
  sheet: FileSummary,
  file: FileSummary,
};

export default function ItemScreen({ id }: { id: string }) {
  // Wrapped, to tell "still loading" from "no such item".
  const result = useLiveQuery(async () => ({ item: await getItem(id) }), [id]);
  const menuOpen = useActionsOpen(id);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  if (!result) return null;

  const { item } = result;
  if (!item || item.trashedAt !== null) {
    return (
      <div className={COLUMN}>
        <TopBar title="" back="/" />
        <EmptyState message="This item is gone." />
      </div>
    );
  }
  const Viewer = VIEWERS[item.kind];

  return (
    <div data-kind={item.kind} className="flex h-dvh flex-col">
      <div className={`${COLUMN} shrink-0`}>
        <TopBar
          back="/"
          title={
            <h1>
              <button
                type="button"
                title="Rename"
                onClick={() => openSheet('rename', [item])}
                className="block min-h-11 w-full truncate rounded-lg text-left font-semibold"
              >
                {item.name}
              </button>
            </h1>
          }
          actions={
            <>
              <div ref={setSlot} className="contents" />
              <IconButton
                icon={Ellipsis}
                label="More"
                aria-haspopup="dialog"
                aria-expanded={menuOpen}
                onClick={(event) =>
                  openSheet('actions', [item], { anchor: anchorFrom(event.currentTarget) })
                }
              />
            </>
          }
        />
      </div>
      <TopBarSlot value={slot}>
        {/* A PDF's pages may use the whole width; everything else keeps to the column. */}
        <div className={`flex min-h-0 flex-1 flex-col ${item.kind === 'pdf' ? '' : COLUMN}`}>
          <Suspense fallback={null}>
            <Viewer key={item.id} item={item} />
          </Suspense>
        </div>
      </TopBarSlot>
    </div>
  );
}
