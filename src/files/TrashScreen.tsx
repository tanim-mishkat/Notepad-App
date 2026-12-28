import { useLiveQuery } from 'dexie-react-hooks';
import { listTrash } from '../db';
import Button from '../ui/Button';
import EmptyState from '../ui/EmptyState';
import TopBar from '../ui/TopBar';
import FileRow from './FileRow';
import { openSheet } from './sheetStore';

export default function TrashScreen() {
  const items = useLiveQuery(listTrash);

  return (
    <>
      <TopBar
        title="Trash"
        back="/files"
        actions={
          !!items?.length && (
            <Button variant="ghost" onClick={() => openSheet('empty')}>
              Empty
            </Button>
          )
        }
      />
      {items?.length === 0 && <EmptyState message="Trash is empty." />}
      <ul>
        {items?.map((item) => (
          <FileRow key={item.id} item={item} />
        ))}
      </ul>
    </>
  );
}
