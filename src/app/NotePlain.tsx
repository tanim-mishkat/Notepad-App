import { saveNoteContent, type Item } from '../db';
import { toast } from '../ui/toast';
import { useTextAutosave } from './autosave';

const saveFailed = (error: unknown) =>
  error instanceof Error && error.message === 'Item not found'
    ? 'This note was deleted elsewhere. Your text is saved as a new note.'
    : 'Could not save this note. Your text is kept and will retry.';

export default function NotePlain({ item }: { item: Item }) {
  const [text, setText] = useTextAutosave({
    id: item.id,
    stored: item.content ?? '',
    save: async (content, base) => {
      const { conflict } = await saveNoteContent(item.id, content, base);
      if (conflict) toast('Edited elsewhere. The other version is saved as a copy.');
    },
    onError: (error) => toast(saveFailed(error)),
  });

  return (
    <textarea
      aria-label="Note"
      placeholder="Write"
      autoFocus={!item.content}
      value={text}
      onChange={(event) => setText(event.target.value)}
      className="w-full flex-1 resize-none bg-transparent px-4 pt-2 pb-[calc(1rem+env(safe-area-inset-bottom))] text-base leading-relaxed outline-none"
    />
  );
}
