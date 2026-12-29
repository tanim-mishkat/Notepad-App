import { useLiveQuery } from 'dexie-react-hooks';
import { LoaderCircle, Upload } from 'lucide-react';
import { useState } from 'react';
import { formatBytes } from '../../app/format';
import { acceptFor, listByKind, type Item } from '../../db';
import { pickAndImport } from '../../files/actions';
import { errorMessage } from '../../files/errors';
import ErrorText from '../../ui/ErrorText';
import KindGlyph from '../../ui/KindGlyph';
import ListRow from '../../ui/ListRow';
import Sheet from '../../ui/Sheet';
import { readBlob, Unavailable } from '../read';
import { info, PdfError, type Size } from './engine';

/** Another file whose pages are in the arrangement. */
export interface Added {
  name: string;
  blob: Blob;
  pages: Size[];
}

interface Props {
  open: boolean;
  onClose: () => void;
  /** The document being arranged, which is not offered to itself. */
  item: Item;
  onAdd: (added: Added) => void;
}

/** Reads a file to be added; one that cannot be written from is turned away here. */
async function toAdd(item: Item): Promise<Added> {
  const blob = await readBlob(item);
  const { pages, readOnly } = await info(blob);
  if (readOnly) throw new PdfError(readOnly);
  return { name: item.name, blob, pages };
}

/** The other PDFs here, and the device: where more pages come from. */
export default function AddPagesSheet({ open, onClose, item, onAdd }: Props) {
  const others = useLiveQuery(
    async () => (open ? (await listByKind('pdf')).filter(({ id }) => id !== item.id) : []),
    [open, item.id],
  );
  const [working, setWorking] = useState<string>();
  const [problem, setProblem] = useState('');

  async function add(items: Item[], id: string) {
    if (working || !items.length) return;
    setWorking(id);
    setProblem('');
    let at = items[0]!;
    try {
      for (at of items) onAdd(await toAdd(at));
      onClose();
    } catch (error) {
      const why =
        error instanceof Unavailable
          ? error.message
          : errorMessage(error, 'Could not add this file. Try again.');
      // Which file, when it is one of several or of a list.
      setProblem(`${at.name}: ${why}`);
    } finally {
      setWorking(undefined);
    }
  }

  const spinner = (id: string) =>
    working === id && (
      <LoaderCircle size={18} className="animate-spin text-text-3" role="img" aria-label="Adding" />
    );

  return (
    <Sheet open={open} onClose={onClose} label="Add pages">
      <h2 className="px-2 py-2 font-semibold">Add pages</h2>
      {problem && <ErrorText className="px-2 pb-2">{problem}</ErrorText>}
      <ul>
        <ListRow
          glyph={<KindGlyph kind="file" icon={Upload} />}
          title="From device"
          trailing={spinner('device')}
          onSelect={() =>
            // Kept beside the document, like anything else that is imported.
            void pickAndImport(acceptFor('pdf'), item.parentId).then((created) =>
              add(
                created.filter(({ kind }) => kind === 'pdf'),
                'device',
              ),
            )
          }
        />
        {others?.map((other) => (
          <ListRow
            key={other.id}
            glyph={<KindGlyph kind="pdf" />}
            title={other.name}
            meta={formatBytes(other.size)}
            trailing={spinner(other.id)}
            onSelect={() => void add([other], other.id)}
          />
        ))}
      </ul>
    </Sheet>
  );
}
