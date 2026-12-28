import { useLiveQuery } from 'dexie-react-hooks';
import { acceptFor, listByKind } from '../db';
import type { WorkKind } from '../db/types';
import { pickAndImport } from '../files/actions';
import FileRow from '../files/FileRow';
import { useNewItem, useOpenWhenReady } from '../files/useOpen';
import Button from '../ui/Button';
import EmptyState from '../ui/EmptyState';
import TopBar from '../ui/TopBar';
import { KINDS, type KindAction } from './kinds';

export default function KindScreen({ kind }: { kind: WorkKind }) {
  const { label, actions, empty } = KINDS[kind];
  const items = useLiveQuery(() => listByKind(kind), [kind]);
  const newItem = useNewItem();
  const openWhenReady = useOpenWhenReady();

  const run: Record<KindAction, { label: string; onClick: () => void }> = {
    new: { label: 'New', onClick: () => newItem({ kind }) },
    open: {
      label: 'Open',
      // Several files stay in the list; a single one opens.
      onClick: () =>
        openWhenReady(
          pickAndImport(acceptFor(kind)).then((created) =>
            created.length === 1 ? created[0] : undefined,
          ),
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
    </div>
  );
}
