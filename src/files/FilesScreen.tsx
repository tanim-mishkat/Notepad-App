import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowUpDown, FolderPlus, ListChecks, Trash2, Upload, X } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { getItem, getPath, listChildren, type Item, type SortKey } from '../db';
import ActionList from '../ui/ActionList';
import { useDismissable } from '../ui/dismiss';
import EmptyState from '../ui/EmptyState';
import Fab from '../ui/Fab';
import IconButton from '../ui/IconButton';
import KindGlyph from '../ui/KindGlyph';
import ListRow from '../ui/ListRow';
import Sheet from '../ui/Sheet';
import TopBar from '../ui/TopBar';
import { useMenu } from '../ui/useMenu';
import { useSingleFlight } from '../ui/useSingleFlight';
import { create, pickAndImport, trashWithUndo } from './actions';
import Breadcrumb from './Breadcrumb';
import FileRow from './FileRow';
import SelectionBar from './SelectionBar';
import { openSheet } from './sheetStore';
import { useFileDrop } from './useFileDrop';
import { useNewItem } from './useOpen';
import { SORT_LABELS, useSort } from './useSort';

// The image engine loads with the first batch, not with the file list.
const BatchSheet = lazy(() => import('../editors/image/BatchSheet'));
// Nor does the PDF engine: with the first PDF that is made here.
const CombineSheet = lazy(() => import('../editors/pdf/CombineSheet'));

export default function FilesScreen({ folderId = null }: { folderId?: string | null }) {
  const [sort, setSort] = useSort();
  const sortMenu = useMenu();
  const newItem = useNewItem();
  const once = useSingleFlight();
  const [selection, setSelection] = useState<Set<string> | null>(null);
  const [batch, setBatch] = useState<{ open: boolean; items: Item[] }>({ open: false, items: [] });
  const [combine, setCombine] = useState<{ open: boolean; items: Item[] }>({
    open: false,
    items: [],
  });
  const path = useLiveQuery(() => getPath(folderId), [folderId]);
  const folder = useLiveQuery(
    async () => ({ item: folderId ? await getItem(folderId) : undefined }),
    [folderId],
  );
  const items = useLiveQuery(() => listChildren(folderId, sort), [folderId, sort]);
  useFileDrop(folderId);

  const selecting = selection !== null;
  const done = () => setSelection(null);
  useDismissable(selecting, done);
  useEffect(() => {
    if (!selecting) return;
    const onKey = (event: KeyboardEvent) => {
      // With a sheet open, Esc belongs to the sheet.
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) setSelection(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selecting]);

  if (folderId && folder && (folder.item?.kind !== 'folder' || folder.item.trashedAt !== null)) {
    return (
      <>
        <TopBar title="Files" back="/files" />
        <EmptyState message="This folder is gone." />
      </>
    );
  }

  const chosen = selection ? (items ?? []).filter((item) => selection.has(item.id)) : [];
  const images = chosen.filter((item) => item.kind === 'image');
  const pdfs = chosen.filter((item) => item.kind === 'pdf');
  const toggle = (id: string) =>
    setSelection((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const parent = path?.at(-2);
  const newFolder = () =>
    once(async () => {
      const created = await create({ kind: 'folder', name: 'New folder', parentId: folderId });
      if (created) openSheet('rename', [created]);
    });

  return (
    <div className="pb-24">
      <TopBar
        title={
          selecting ? (
            `${chosen.length} selected`
          ) : folderId ? (
            <Breadcrumb path={path ?? []} />
          ) : (
            'Files'
          )
        }
        back={folderId && !selecting ? (parent ? `/files/${parent.id}` : '/files') : undefined}
        leading={selecting && <IconButton icon={X} label="Cancel selection" onClick={done} />}
        actions={
          !selecting && (
            <>
              <IconButton icon={FolderPlus} label="New folder" onClick={newFolder} />
              <IconButton
                icon={Upload}
                label="Import"
                onClick={() => pickAndImport(undefined, folderId)}
              />
              <IconButton
                icon={ArrowUpDown}
                label="Sort"
                aria-haspopup="dialog"
                aria-expanded={sortMenu.open}
                onClick={(event) => sortMenu.show(event.currentTarget)}
              />
              <IconButton
                icon={ListChecks}
                label="Select"
                disabled={!items?.length}
                onClick={() => setSelection(new Set())}
              />
            </>
          )
        }
      />

      {/* Waits for the folder too, so a missing one never reads as empty. */}
      {folder && items?.length === 0 && <EmptyState message="Add a note, folder or file." />}
      <ul>
        {items?.map((item) => (
          <FileRow
            key={item.id}
            item={item}
            selected={selection?.has(item.id)}
            onToggle={selecting ? () => toggle(item.id) : undefined}
            onLongPress={() => setSelection(new Set([item.id]))}
          />
        ))}
      </ul>
      {!folderId && !selecting && (
        <ul className="mt-4 border-t border-line">
          <ListRow glyph={<KindGlyph kind="file" icon={Trash2} />} title="Trash" href="/trash" />
        </ul>
      )}

      {selecting ? (
        <SelectionBar
          count={chosen.length}
          images={images.length}
          pdfs={pdfs.length}
          onConvert={() => setBatch({ open: true, items: images })}
          onMerge={() => setCombine({ open: true, items: pdfs })}
          onMove={() => openSheet('move', chosen, { onDone: done })}
          onDelete={() => {
            void trashWithUndo(chosen.map((item) => item.id));
            done();
          }}
        />
      ) : (
        <Fab label="New note" onClick={() => newItem({ kind: 'note', parentId: folderId })} />
      )}

      {batch.items.length > 0 && (
        <Suspense fallback={null}>
          <BatchSheet
            open={batch.open}
            items={batch.items}
            onClose={() => setBatch((state) => ({ ...state, open: false }))}
            onDone={done}
            onPdf={() => {
              setBatch((state) => ({ ...state, open: false }));
              setCombine({ open: true, items: batch.items });
            }}
          />
        </Suspense>
      )}
      {combine.items.length > 0 && (
        <Suspense fallback={null}>
          <CombineSheet
            open={combine.open}
            items={combine.items}
            onClose={() => setCombine((state) => ({ ...state, open: false }))}
            onDone={done}
          />
        </Suspense>
      )}

      <Sheet open={sortMenu.open} anchor={sortMenu.anchor} onClose={sortMenu.hide} label="Sort">
        <ActionList
          actions={(Object.keys(SORT_LABELS) as SortKey[]).map((key) => ({
            label: SORT_LABELS[key],
            icon: ArrowUpDown,
            checked: key === sort,
            onClick: () => {
              setSort(key);
              sortMenu.hide();
            },
          }))}
        />
      </Sheet>
    </div>
  );
}
