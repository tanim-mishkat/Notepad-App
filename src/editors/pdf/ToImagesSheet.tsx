import { useState } from 'react';
import { navigate } from 'wouter/use-browser-location';
import { formatBytes } from '../../app/format';
import type { Item } from '../../db';
import { itemHref } from '../../files/actions';
import Button from '../../ui/Button';
import ErrorText from '../../ui/ErrorText';
import Segmented, { type Option } from '../../ui/Segmented';
import Sheet from '../../ui/Sheet';
import { toast } from '../../ui/toast';
import { useMade } from '../../ui/useMade';
import { runCount, type RunResult } from '../run';
import { RunBar, RunDone, RunHeading } from '../RunProgress';
import { useRun } from '../useRun';
import type { PdfDocument } from './engine';
import { runMany } from './many';
import { saveImageBeside } from './save';
import { DPI, pageImageName, pixelSize } from './tools';

interface Props {
  open: boolean;
  onClose: () => void;
  item: Item;
  /** The open document: its pages are drawn from it, without reading the file again. */
  doc: PdfDocument;
  /** The page being read, from 0. */
  current: number;
  /** Pages picked in the organiser, in the order of the file. */
  selected: number[];
}

type Format = 'jpeg' | 'png';
type Scope = 'all' | 'page' | 'selected';
const FORMATS: Option<Format>[] = [
  { value: 'jpeg', label: 'JPEG' },
  { value: 'png', label: 'PNG' },
];
const RESOLUTIONS: Option<number>[] = DPI.map((dpi) => ({ value: dpi, label: `${dpi} dpi` }));

/** One saved alone can be opened from where it is told. */
const sayOpen = ({ saved }: RunResult) =>
  saved.length === 1
    ? toast('Saved', {
        label: 'Open',
        run: () => navigate(itemHref(saved[0]!), { state: { inApp: true } }),
      })
    : toast(`${saved.length} saved`);

/** Pages as pictures: new image files beside the PDF. */
export default function ToImagesSheet({ open, onClose, item, doc, current, selected }: Props) {
  const { pages } = doc.info;
  const [format, setFormat] = useState<Format>('jpeg');
  const [dpi, setDpi] = useState(150);
  const [picked, setPicked] = useState<Scope>('all');
  const { phase, running, start, cancel } = useRun({ open, onClose, saved: sayOpen });

  const scopes: Option<Scope>[] = [
    { value: 'all', label: `All ${pages.length}` },
    { value: 'page', label: `Page ${current + 1}` },
    ...(selected.length
      ? [{ value: 'selected' as const, label: `Selected ${selected.length}` }]
      : []),
  ];
  const scope = scopes.some(({ value }) => value === picked) ? picked : 'all';
  const list =
    scope === 'all' ? pages.map((_, page) => page) : scope === 'page' ? [current] : selected;
  const sample = list[0] ?? 0;

  // The one place a page becomes a picture.
  const picture = (page: number, signal: AbortSignal) => doc.image(page, { format, dpi }, signal);

  // One page really made, to show what each file will be.
  const { made } = useMade<Blob>(
    doc,
    open && !running ? JSON.stringify([format, dpi, sample]) : '',
    'sample',
    (_, signal) => picture(sample, signal),
  );
  const pixels = pixelSize(pages[sample]!, dpi);

  const run = () =>
    start(list.length, (onProgress, signal) =>
      runMany(
        list.map((page) => ({
          name: pageImageName(item.name, page, format),
          make: (stop) => picture(page, stop),
        })),
        (name, image) => saveImageBeside(item, image, name, format),
        onProgress,
        signal,
      ),
    );

  if (phase.name === 'done') {
    return (
      <Sheet open={open} onClose={onClose} label="Save as images">
        <RunDone kind="pdf" result={phase.result} onClose={onClose} />
      </Sheet>
    );
  }

  const progress = phase.name === 'running' ? phase.progress : undefined;
  return (
    <Sheet open={open} onClose={onClose} label="Save as images">
      <div className="flex flex-col gap-4 p-2">
        {progress ? (
          <>
            <RunHeading kind="pdf">{runCount(progress)}</RunHeading>
            <RunBar progress={progress} />
          </>
        ) : (
          <>
            <h2 className="sr-only">Save as images</h2>
            <Segmented label="Format" value={format} options={FORMATS} onChange={setFormat} />
            <Segmented label="Resolution" value={dpi} options={RESOLUTIONS} onChange={setDpi} />
            {pages.length > 1 && (
              <Segmented label="Pages" value={scope} options={scopes} onChange={setPicked} />
            )}
            <div
              role="status"
              aria-busy={made.status === 'busy'}
              className="border-t border-line pt-3"
            >
              <div className="flex min-h-6 items-center">
                {made.status === 'failed' ? (
                  <ErrorText role={undefined}>{made.error.message}.</ErrorText>
                ) : (
                  <p className="text-sm text-text-2 tabular-nums">
                    {list.length > 1 && `Page ${sample + 1}: `}
                    {pixels.width} × {pixels.height}
                    {made.status === 'done' && ` · ${formatBytes(made.value.size)}`}
                  </p>
                )}
              </div>
            </div>
          </>
        )}

        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={running ? cancel : onClose}>
            Cancel
          </Button>
          {!running && (
            <Button disabled={!list.length || made.status === 'failed'} onClick={run}>
              {list.length === 1 ? 'Save image' : `Save ${list.length} images`}
            </Button>
          )}
        </div>
      </div>
    </Sheet>
  );
}
