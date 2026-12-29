import { useLiveQuery } from 'dexie-react-hooks';
import { lazy, Suspense, useState } from 'react';
import { acceptFor, listByKind, type Item } from '../db';
import type { WorkKind } from '../db/types';
import { pickAndImport } from '../files/actions';
import FileRow from '../files/FileRow';
import { useNewItem, useOpenWhenReady } from '../files/useOpen';
import Button from '../ui/Button';
import EmptyState from '../ui/EmptyState';
import { toast } from '../ui/toast';
import TopBar from '../ui/TopBar';
import { KINDS, type KindAction } from './kinds';

// The image engine loads with the first batch, not with this list.
const BatchSheet = lazy(() => import('../editors/image/BatchSheet'));
// Nor does the PDF engine: with the first PDF that is made here.
const CombineSheet = lazy(() => import('../editors/pdf/CombineSheet'));

type Picked = { open: boolean; items: Item[] };
const NONE: Picked = { open: false, items: [] };

export default function KindScreen({ kind }: { kind: WorkKind }) {
  const { label, actions, empty, newAsNote } = KINDS[kind];
  const items = useLiveQuery(() => listByKind(kind), [kind]);
  const newItem = useNewItem();
  const openWhenReady = useOpenWhenReady();
  const [batch, setBatch] = useState(NONE);
  // What goes into one PDF: images picked for it, or several PDFs opened together.
  const [combine, setCombine] = useState({ ...NONE, made: false });

  const run: Record<KindAction, { label: string; onClick: () => void }> = {
    new: {
      label: 'New',
      onClick: () => {
        void newItem({ kind: newAsNote ? 'note' : kind });
        if (newAsNote) toast(newAsNote);
      },
    },
    open: {
      label: 'Open',
      // A single file opens. Several stay in the list; images can be converted together.
      onClick: () =>
        openWhenReady(
          pickAndImport(acceptFor(kind)).then((created) => {
            if (created.length === 1) return created[0];
            // What was picked may hold other files; without two images there is no batch.
            const images = created.filter((item) => item.kind === 'image');
            if (kind === 'image' && images.length > 1) setBatch({ open: true, items: images });
            const pdfs = created.filter((item) => item.kind === 'pdf');
            if (kind === 'pdf' && pdfs.length > 1)
              setCombine({ open: true, items: pdfs, made: false });
          }),
        ),
    },
    images: {
      label: 'From images',
      onClick: () =>
        void pickAndImport(acceptFor('image')).then((created) => {
          const images = created.filter((item) => item.kind === 'image');
          if (images.length) setCombine({ open: true, items: images, made: true });
        }),
    },
  };

  return (
    <div data-kind={kind}>
      <TopBar title={label} back="/" />
      <div className="flex gap-3 px-4 py-2">
        {actions.map((action, i) => (
          <Button
            key={action}
            variant={i === 0 ? 'primary' : 'secondary'}
            className="min-w-28"
            onClick={run[action].onClick}
          >
            {run[action].label}
          </Button>
        ))}
      </div>
      {items?.length === 0 && <EmptyState message={empty} />}
      <ul className="mt-2">
        {items?.map((item) => (
          <FileRow key={item.id} item={item} />
        ))}
      </ul>
      {batch.items.length > 0 && (
        <Suspense fallback={null}>
          <BatchSheet
            open={batch.open}
            items={batch.items}
            onClose={() => setBatch((state) => ({ ...state, open: false }))}
            onPdf={() => {
              setBatch((state) => ({ ...state, open: false }));
              setCombine({ open: true, items: batch.items, made: false });
            }}
          />
        </Suspense>
      )}
      {combine.items.length > 0 && (
        <Suspense fallback={null}>
          <CombineSheet
            open={combine.open}
            items={combine.items}
            openResult={combine.made}
            onClose={() => setCombine((state) => ({ ...state, open: false }))}
          />
        </Suspense>
      )}
    </div>
  );
}
