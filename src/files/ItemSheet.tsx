import { deleteTrashedForever, emptyTrash, getItem, type Item } from '../db';
import ActionList from '../ui/ActionList';
import ErrorBoundary from '../ui/ErrorBoundary';
import KindGlyph from '../ui/KindGlyph';
import Sheet from '../ui/Sheet';
import { toast } from '../ui/toast';
import Confirm from './Confirm';
import { toastError } from './errors';
import { itemActions } from './itemActions';
import MovePicker from './MovePicker';
import RenameForm from './RenameForm';
import { closeSheet, useItemSheet } from './sheetStore';

const LABELS = {
  actions: 'Actions',
  rename: 'Rename',
  move: 'Move',
  purge: 'Delete forever',
  empty: 'Empty trash',
};

/** Closes the confirm and deletes, once. */
function destroy(task: () => Promise<void>) {
  if (!useItemSheet.getState().open) return;
  closeSheet();
  task().catch((error) => toastError(error, 'Could not delete. Try again.'));
}

/** It may have been restored while the confirm was up. */
async function purge({ id }: Item) {
  await deleteTrashedForever([id]);
  if (await getItem(id)) toast('That item was restored and kept.');
}

function sheetFailed() {
  closeSheet();
  toast('That could not be loaded. Try again.');
}

function Content() {
  const { view, items, anchor, onDone } = useItemSheet();
  const item = items[0];

  if (view === 'empty') {
    return (
      <Confirm
        title="Delete everything in trash forever?"
        confirmLabel="Empty"
        onCancel={closeSheet}
        onConfirm={() => destroy(emptyTrash)}
      />
    );
  }
  if (!item) return null;
  if (view === 'purge') {
    return (
      <Confirm
        title={`Delete "${item.name}" forever?`}
        confirmLabel="Delete"
        onCancel={closeSheet}
        onConfirm={() => destroy(() => purge(item))}
      />
    );
  }
  if (view === 'move') {
    return <MovePicker items={items} onDone={() => onDone?.()} onClose={closeSheet} />;
  }
  return (
    <div data-kind={item.kind}>
      {/* A desktop menu sits next to its item, so it needs no title. */}
      <div
        className={`flex items-center gap-3 px-2 py-2 ${
          anchor && view === 'actions' ? 'md:hidden' : ''
        }`}
      >
        <KindGlyph kind={item.kind} />
        <h2 className="min-w-0 truncate font-semibold">{item.name}</h2>
      </div>
      {view === 'rename' ? (
        <RenameForm item={item} onDone={closeSheet} />
      ) : (
        <ActionList actions={itemActions(item)} />
      )}
    </div>
  );
}

export default function ItemSheet() {
  const { open, view, seq, anchor } = useItemSheet();
  return (
    <Sheet
      open={open}
      onClose={closeSheet}
      label={LABELS[view]}
      anchor={view === 'actions' ? anchor : null}
    >
      <ErrorBoundary key={seq} fallback={null} onError={sheetFailed}>
        <Content />
      </ErrorBoundary>
    </Sheet>
  );
}
