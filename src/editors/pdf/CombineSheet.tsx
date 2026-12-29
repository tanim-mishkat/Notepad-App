import { useEffect, useRef, useState } from 'react';
import { navigate } from 'wouter/use-browser-location';
import type { Item } from '../../db';
import { itemHref } from '../../files/actions';
import { errorMessage } from '../../files/errors';
import Button from '../../ui/Button';
import ErrorText from '../../ui/ErrorText';
import KindGlyph from '../../ui/KindGlyph';
import Segmented, { type Option } from '../../ui/Segmented';
import Sheet from '../../ui/Sheet';
import { toast } from '../../ui/toast';
import { readBlob, Unavailable } from '../read';
import { assemble, imagesToPdf, info, PdfError, type ImagesToPdfOptions } from './engine';
import { mergeRefs } from './organise';
import OrderList from './OrderList';
import './pdf.css';
import { savePdfBeside } from './save';
import { fromImagesName, MARGINS, mergedName, type Margin } from './tools';

interface Props {
  open: boolean;
  /** Images become the pages of one PDF; without any, the PDFs are merged. */
  items: Item[];
  onClose: () => void;
  /** After the PDF is saved. */
  onDone?: () => void;
  /** Goes to the PDF once it is saved, instead of offering to. */
  openResult?: boolean;
}

type PageSize = ImagesToPdfOptions['page'];
const SIZES: Option<PageSize>[] = [
  { value: 'fit', label: 'Fit' },
  { value: 'a4', label: 'A4' },
  { value: 'letter', label: 'Letter' },
];
const MARGIN_OPTIONS: Option<Margin>[] = [
  { value: 'none', label: 'None' },
  { value: 'small', label: 'Small' },
  { value: 'large', label: 'Large' },
];

/** A failure with the file it is about. */
class About extends Error {}

async function read(item: Item): Promise<Blob> {
  try {
    return await readBlob(item);
  } catch (error) {
    throw new About(
      `${item.name}: ${error instanceof Unavailable ? error.message : 'Could not be read.'}`,
    );
  }
}

/** Every page of each PDF, one file after another. */
async function merge(items: Item[], blobs: Blob[], signal: AbortSignal): Promise<Blob> {
  const counts: number[] = [];
  for (const [i, blob] of blobs.entries()) {
    try {
      const { pages, readOnly } = await info(blob);
      if (readOnly) throw new PdfError(readOnly);
      counts.push(pages.length);
    } catch (error) {
      throw new About(`${items[i]!.name}: ${errorMessage(error, 'Could not be read.')}`);
    }
  }
  return assemble(blobs, mergeRefs(counts), signal);
}

function Content({ open, items, onClose, onDone, openResult }: Props) {
  const images = items.filter((item) => item.kind === 'image');
  const fromImages = images.length > 0;
  const [order, setOrder] = useState(() =>
    fromImages ? images : items.filter((item) => item.kind === 'pdf'),
  );
  const [page, setPage] = useState<PageSize>('fit');
  const [margin, setMargin] = useState<Margin>('none');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const abort = useRef<AbortController>(undefined);
  const shown = useRef(open);

  // A sheet that is put away, or left, is not left working out of sight.
  useEffect(() => {
    shown.current = open;
    if (!open) abort.current?.abort();
  }, [open]);
  useEffect(() => () => abort.current?.abort(), []);

  async function save() {
    if (busy || !order.length) return;
    const controller = new AbortController();
    abort.current = controller;
    const { signal } = controller;
    setBusy(true);
    setProblem('');
    try {
      const blobs: Blob[] = [];
      for (const item of order) blobs.push(await read(item));
      const made = fromImages
        ? await imagesToPdf(blobs, { page, margin: MARGINS[margin] }, signal)
        : await merge(order, blobs, signal);
      if (signal.aborted) return;
      const first = order[0]!;
      const name = fromImages ? fromImagesName(first.name) : mergedName(first.name);
      const created = await savePdfBeside(first, made, name);
      const go = () => navigate(itemHref(created), { state: { inApp: true } });
      onDone?.();
      if (shown.current) onClose();
      if (openResult && shown.current) {
        toast('Saved');
        go();
      } else toast('Saved', { label: 'Open', run: go });
    } catch (error) {
      if (signal.aborted || (error as Error).name === 'AbortError') return;
      setProblem(
        error instanceof About ? error.message : errorMessage(error, 'Could not save. Try again.'),
      );
    } finally {
      if (abort.current === controller) setBusy(false);
    }
  }

  const count = `${order.length} ${fromImages ? 'image' : 'PDF'}${order.length === 1 ? '' : 's'}`;
  return (
    <div className="flex flex-col gap-4 p-2">
      <div className="flex items-center gap-3">
        <KindGlyph kind="pdf" />
        <h2 className="font-semibold tabular-nums">{count} to one PDF</h2>
      </div>
      <OrderList items={order} onChange={setOrder} disabled={busy} />
      {fromImages && (
        <>
          <Segmented
            label="Page size"
            value={page}
            options={SIZES}
            onChange={setPage}
            disabled={busy}
          />
          <div className="flex items-center gap-3">
            <span className="w-16 shrink-0 text-sm text-text-2" aria-hidden>
              Margin
            </span>
            <Segmented
              label="Margin"
              className="flex-1"
              value={margin}
              options={MARGIN_OPTIONS}
              onChange={setMargin}
              disabled={busy}
            />
          </div>
        </>
      )}
      {problem && <ErrorText>{problem}</ErrorText>}
      <div className="flex justify-end gap-2">
        <Button
          variant="secondary"
          onClick={() => {
            abort.current?.abort();
            setBusy(false);
            onClose();
          }}
        >
          Cancel
        </Button>
        <Button disabled={order.length < (fromImages ? 1 : 2)} loading={busy} onClick={save}>
          {fromImages ? 'Save' : 'Merge'}
        </Button>
      </div>
    </div>
  );
}

/** Several files into one PDF, in an order of the user's choosing, saved beside the first. */
export default function CombineSheet(props: Props) {
  const { open, items, onClose } = props;
  // A new set of items starts a new form; the old one stays while the sheet closes.
  const [shown, setShown] = useState({ items, seq: 0 });
  if (shown.items !== items) setShown({ items, seq: shown.seq + 1 });

  return (
    <Sheet open={open} onClose={onClose} label="Make PDF">
      <div data-kind="pdf">
        <Content key={shown.seq} {...props} items={shown.items} />
      </div>
    </Sheet>
  );
}
