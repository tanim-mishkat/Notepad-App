import { useLiveQuery } from 'dexie-react-hooks';
import { ChevronLeft, ChevronRight, FolderPlus } from 'lucide-react';
import { useState } from 'react';
import { createItem, getPath, listChildren, moveItems, type Item } from '../db';
import Button from '../ui/Button';
import ErrorText from '../ui/ErrorText';
import IconButton from '../ui/IconButton';
import KindGlyph from '../ui/KindGlyph';
import ListRow from '../ui/ListRow';
import { useSingleFlight } from '../ui/useSingleFlight';
import { errorMessage, toastError } from './errors';

interface Props {
  items: Item[];
  onDone: () => void;
  onClose: () => void;
}

export default function MovePicker({ items, onDone, onClose }: Props) {
  const [folderId, setFolderId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const once = useSingleFlight();
  const moving = new Set(items.map((item) => item.id));
  const path = useLiveQuery(() => getPath(folderId), [folderId]) ?? [];
  const loaded = useLiveQuery(
    async () => ({ folderId, children: await listChildren(folderId) }),
    [folderId],
  );
  // Folders being moved are not targets, which also keeps their descendants out of reach.
  const folders = (loaded?.children ?? []).filter(
    (item) => item.kind === 'folder' && !moving.has(item.id),
  );
  const none = loaded?.folderId === folderId && !folders.length;
  const invalid = items.every((item) => item.parentId === folderId);

  const openFolder = (id: string | null) => {
    setError('');
    setFolderId(id);
  };

  const move = () =>
    once(async () => {
      try {
        await moveItems([...moving], folderId);
        onDone();
      } catch (error) {
        toastError(error, 'Could not move. Try another folder.');
      }
      onClose();
    });

  // Shown here: a toast would be hidden under the sheet on a phone.
  const newFolder = () =>
    once(async () => {
      setError('');
      try {
        await createItem({ kind: 'folder', name: 'New folder', parentId: folderId });
      } catch (cause) {
        setError(errorMessage(cause, 'Could not create a folder. Try again.'));
      }
    });

  return (
    <>
      <div className="flex items-center gap-1">
        {folderId !== null && (
          <IconButton
            icon={ChevronLeft}
            label="Back"
            onClick={() => openFolder(path.at(-1)?.parentId ?? null)}
          />
        )}
        <h2 className="min-w-0 flex-1 truncate px-2 py-2 font-semibold">
          {folderId === null ? 'Files' : path.at(-1)?.name}
        </h2>
      </div>
      <div className="max-h-[45dvh] min-h-28 overflow-y-auto">
        {none && <p className="px-4 py-3 text-sm text-text-2">No folders here.</p>}
        <ul>
          {folders.map((folder) => (
            <ListRow
              key={folder.id}
              glyph={<KindGlyph kind="folder" />}
              title={folder.name}
              trailing={<ChevronRight size={20} className="text-text-3" aria-hidden />}
              onSelect={() => openFolder(folder.id)}
            />
          ))}
          {none && (
            <ListRow
              glyph={<KindGlyph kind="folder" icon={FolderPlus} />}
              title="New folder"
              onSelect={newFolder}
            />
          )}
        </ul>
      </div>
      {error && <ErrorText className="px-4 pt-2">{error}</ErrorText>}
      <Button className="mt-2 w-full" disabled={invalid} onClick={move}>
        Move here
      </Button>
    </>
  );
}
