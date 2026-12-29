import { useLiveQuery } from 'dexie-react-hooks';
import { LoaderCircle, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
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

  // Which asking this is: putting the sheet away takes back what was asked of it.
  const asking = useRef(0);
  const close = () => {
    asking.current++;
    setWorking(undefined);
    onClose();
  };

  async function add(from: () => Promise<Item[]>, id: string) {
    if (working) return;
    const mine = asking.current;
    const current = () => mine === asking.current;
    let at: Item | undefined;
    try {
      // Choosing on the device may take any time, or come to nothing.
      const items = await from();
      if (!current() || !items.length) return;
      setWorking(id);
      setProblem('');
      for (at of items) {
        const added = await toAdd(at);
        if (!current()) return;
        onAdd(added);
      }
      if (current()) onClose();
    } catch (error) {
      if (!current()) return;
      const why =
        error instanceof Unavailable
          ? error.message
          : errorMessage(error, 'Could not add this file. Try again.');
      // Which file, when it is one of several or of a list.
      setProblem(at ? `${at.name}: ${why}` : why);
    } finally {
      if (current()) setWorking(undefined);
    }
  }

  const spinner = (id: string) =>
    working === id && (
      <LoaderCircle size={18} className="animate-spin text-text-3" role="img" aria-label="Adding" />
    );

  return (
    <Sheet open={open} onClose={close} label="Add pages">
      <h2 className="px-2 py-2 font-semibold">Add pages</h2>
      {problem && <ErrorText className="px-2 pb-2">{problem}</ErrorText>}
      <ul>
        <ListRow
          glyph={<KindGlyph kind="file" icon={Upload} />}
          title="From device"
          trailing={spinner('device')}
          onSelect={() =>
            // Kept beside the document, like anything else that is imported.
            void add(
              async () =>
                (await pickAndImport(acceptFor('pdf'), item.parentId)).filter(
                  ({ kind }) => kind === 'pdf',
                ),
              'device',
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
            onSelect={() => void add(async () => [other], other.id)}
          />
        ))}
      </ul>
    </Sheet>
  );
}
