import { ArrowRight, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { navigate } from 'wouter/use-browser-location';
import type { Item } from '../../db';
import { formatBytes } from '../../app/format';
import { deliver, itemHref } from '../../files/actions';
import { errorMessage } from '../../files/errors';
import Button from '../../ui/Button';
import ErrorText from '../../ui/ErrorText';
import Sheet from '../../ui/Sheet';
import { toast } from '../../ui/toast';
import {
  outputSize,
  supportedOutputs,
  type Edits,
  type ImageErrorCode,
  type ImageInfo,
  type OutFormat,
  type Result,
} from './engine';
import OutputFields from './OutputFields';
import {
  convertedName,
  defaultFormat,
  defaultOptions,
  editedName,
  FIRST_FRAME,
  limitNote,
  toOutput,
  type OutputOptions,
} from './output';
import { saveBeside } from './save';
import { useEstimate } from './useEstimate';

interface Props {
  open: boolean;
  onClose: () => void;
  item: Item;
  blob: Blob;
  info: ImageInfo;
  edits: Edits;
  /** A file of these edits was saved, exported or shared. */
  onDelivered?: (edits: Edits) => void;
}

type Task = 'save' | 'export' | 'share';

const FAILED: Record<Task, string> = {
  save: 'Could not save. Try again.',
  export: 'Could not export. Try again.',
  share: 'Could not share. Use Export instead.',
};

/** What gets past an estimate that failed, where there is something. */
const WAYS_OUT: Partial<Record<ImageErrorCode, string>> = {
  'too-large': ' Set a limit or resize it.',
  'format-limit': ' Pick another format or set a limit.',
};

const dimensions = ({ width, height }: { width: number; height: number }) => `${width} × ${height}`;

/** Room for the lines of the result, so the sheet keeps its height while one is made. */
const ROOM = ['min-h-12', 'min-h-18', 'min-h-24'];

/** Read as "to" between two values. */
const Arrow = () => (
  <>
    <ArrowRight size={16} className="shrink-0 text-text-3" aria-hidden />
    <span className="sr-only">to</span>
  </>
);

/** Where format and size are chosen, with the real result shown before it is kept. */
export default function OutputSheet({
  open,
  onClose,
  item,
  blob,
  info,
  edits,
  onDelivered,
}: Props) {
  const [formats, setFormats] = useState<OutFormat[]>(['jpeg', 'png']);
  const [options, setOptions] = useState<OutputOptions>(() =>
    defaultOptions(defaultFormat(info.format, ['jpeg', 'png'])),
  );
  // Until a format is picked, it follows what the device turns out to write.
  const [picked, setPicked] = useState(false);
  const [task, setTask] = useState<Task>();
  const [problem, setProblem] = useState('');
  // Whether the sheet is still there to act on once a save has been written.
  const shown = useRef(false);

  useEffect(() => {
    let active = true;
    void supportedOutputs().then((supported) => active && setFormats(supported));
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    shown.current = open;
    return () => {
      shown.current = false;
    };
  }, [open]);

  const current = picked ? options : { ...options, format: defaultFormat(info.format, formats) };
  const output = toOutput(current);
  const { estimate, held, ready } = useEstimate(blob, edits, output, open);
  const busy = estimate.status === 'busy';
  // While the next result is made, the last one stays in view.
  const made = estimate.status === 'done' ? estimate : busy ? held : undefined;
  const result = made?.result;
  const size = result ?? outputSize(info, edits);
  const resized = size.width !== info.width || size.height !== info.height;
  const failed = estimate.status === 'failed' ? estimate.error : undefined;
  const limited = output?.maxBytes !== undefined;
  const edited = Object.keys(edits).length > 0;

  function change(next: OutputOptions) {
    setPicked(true);
    setProblem('');
    setOptions(next);
  }

  function report(kind: Task, error: unknown) {
    // A failed estimate is already shown in its own words; an aborted one was replaced.
    if (['ImageError', 'AbortError'].includes((error as Error).name)) return;
    setProblem(errorMessage(error, FAILED[kind]));
  }

  async function run(kind: Task, keep: (result: Result, name: string) => unknown) {
    if (task) return;
    setTask(kind);
    setProblem('');
    try {
      // The choices are held still meanwhile, so this is the result that was asked for.
      const wanted = await ready();
      await keep(wanted, (edited ? editedName : convertedName)(item.name, current.format));
    } catch (error) {
      report(kind, error);
    } finally {
      setTask(undefined);
    }
  }

  const save = () =>
    run('save', async (wanted) => {
      const created = await saveBeside(item, wanted.blob, current.format, edited);
      toast('Saved');
      onDelivered?.(edits);
      // Whoever left meanwhile stays where they went.
      if (!shown.current) return;
      onClose();
      // The result takes the place of the screen it was made on; Back still leads out of it.
      navigate(itemHref(created), { replace: true, state: history.state });
    });
  const send = (mode: 'save' | 'share') => () => {
    // Sharing needs the tap itself, which a wait for the result would use up.
    if (busy) return;
    const kind = mode === 'save' ? 'export' : 'share';
    void run(kind, (wanted, name) => {
      const sent = deliver(wanted.blob, name, mode).then((done) => {
        if (!done) return;
        onDelivered?.(edits);
        onClose();
      });
      // A share sheet that never answers does not hold this one.
      return mode === 'save' ? sent : void sent.catch((error) => report(kind, error));
    });
  };

  const unusable = !output || !!failed;
  const waiting = 'aria-disabled:opacity-40';

  return (
    <Sheet open={open} onClose={onClose} label="Save">
      <div className="flex flex-col gap-4 p-2">
        <h2 className="sr-only">Save</h2>
        <OutputFields
          options={current}
          onChange={change}
          formats={formats}
          found={limited && made?.output.maxBytes !== undefined ? result?.quality : undefined}
          disabled={!!task}
        />

        <div role="status" aria-busy={busy} className="border-t border-line pt-3">
          <div className={`flex flex-col justify-center gap-1 ${ROOM[+limited + +info.animated]}`}>
            {failed ? (
              <ErrorText role={undefined}>
                {failed.message}.{WAYS_OUT[failed.code]}
              </ErrorText>
            ) : (
              <>
                <p className="flex items-center gap-2 font-semibold tabular-nums">
                  <span className="font-normal text-text-2">{formatBytes(blob.size)}</span>
                  <Arrow />
                  {result ? (
                    <span className={`transition-opacity ${busy ? 'opacity-40' : ''}`}>
                      {formatBytes(result.blob.size)}
                    </span>
                  ) : (
                    !busy && <span className="text-text-3">–</span>
                  )}
                  {busy && (
                    <LoaderCircle
                      size={16}
                      className="animate-spin text-text-3"
                      role="img"
                      aria-label="Working"
                    />
                  )}
                </p>
                <p className="flex items-center gap-2 text-sm text-text-2 tabular-nums">
                  {resized && (
                    <>
                      {dimensions(info)}
                      <Arrow />
                    </>
                  )}
                  {dimensions(size)}
                </p>
                {limited && (
                  <p className="min-h-5 text-sm text-text-2">
                    {limitNote(result, made?.output ?? null, resized)}
                  </p>
                )}
                {info.animated && <p className="text-sm text-text-2">{FIRST_FRAME}</p>}
              </>
            )}
          </div>
        </div>

        {problem && <ErrorText>{problem}</ErrorText>}
        <div className="flex gap-2">
          <Button
            variant="secondary"
            disabled={unusable}
            aria-disabled={busy || undefined}
            className={waiting}
            loading={task === 'share'}
            onClick={send('share')}
          >
            Share
          </Button>
          <Button
            variant="secondary"
            disabled={unusable}
            aria-disabled={busy || undefined}
            className={waiting}
            loading={task === 'export'}
            onClick={send('save')}
          >
            Export
          </Button>
          <Button className="flex-1" disabled={unusable} loading={task === 'save'} onClick={save}>
            Save
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
