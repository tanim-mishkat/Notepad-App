import { useLiveQuery } from 'dexie-react-hooks';
import { lazy, Suspense, useState } from 'react';
import { acceptFor, listByKind, type Item } from '../db';
import type { WorkKind } from '../db/types';
import { pickAndImport } from '../files/actions';
import FileRow from '../files/FileRow';
import { useNewItem, useOpenWhenReady } from '../files/useOpen';
import Button from '../ui/Button';
import EmptyState from '../ui/EmptyState';
import TopBar from '../ui/TopBar';
import { KINDS, type KindAction } from './kinds';

// The image engine loads with the first batch, not with this list.
const BatchSheet = lazy(() => import('../editors/image/BatchSheet'));

export default function KindScreen({ kind }: { kind: WorkKind }) {
  const { label, actions, empty } = KINDS[kind];
  const items = useLiveQuery(() => listByKind(kind), [kind]);
  const newItem = useNewItem();
  const openWhenReady = useOpenWhenReady();
  const [batch, setBatch] = useState<{ open: boolean; items: Item[] }>({ open: false, items: [] });

  const run: Record<KindAction, { label: string; onClick: () => void }> = {
    new: { label: 'New', onClick: () => newItem({ kind }) },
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
          }),
        ),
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
          />
        </Suspense>
      )}
    </div>
  );
}
