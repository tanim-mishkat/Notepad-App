import { ArrowRight, LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { navigate } from 'wouter/use-browser-location';
import { formatBytes } from '../../app/format';
import type { Item } from '../../db';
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
  defaultFormat,
  defaultOptions,
  editedName,
  resultNotes,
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
}

type Task = 'save' | 'export' | 'share';

/** What gets past an estimate that failed, where there is something. */
const WAYS_OUT: Partial<Record<ImageErrorCode, string>> = {
  'too-large': ' Set a limit or resize it.',
  'format-limit': ' Pick another format or set a limit.',
};

const dimensions = ({ width, height }: { width: number; height: number }) => `${width} × ${height}`;

/** Read as "to" between two values. */
const Arrow = () => (
  <>
    <ArrowRight size={16} className="shrink-0 text-text-3" aria-hidden />
    <span className="sr-only">to</span>
  </>
);

/** Where format and size are chosen, with the real result shown before it is kept. */
export default function OutputSheet({ open, onClose, item, blob, info, edits }: Props) {
  const [formats, setFormats] = useState<OutFormat[]>(['jpeg', 'png']);
  const [options, setOptions] = useState<OutputOptions>(() =>
    defaultOptions(defaultFormat(info.format, ['jpeg', 'png'])),
  );
  // Until a format is picked, it follows what the device turns out to write.
  const [picked, setPicked] = useState(false);
  const [task, setTask] = useState<Task>();
  const [problem, setProblem] = useState('');

  useEffect(() => {
    let active = true;
    void supportedOutputs().then((supported) => active && setFormats(supported));
    return () => {
      active = false;
    };
  }, []);

  const current = picked ? options : { ...options, format: defaultFormat(info.format, formats) };
  const output = toOutput(current);
  const { estimate, ready } = useEstimate(blob, edits, output, open);
  const result = estimate.status === 'done' ? estimate.result : undefined;
  const planned = outputSize(info, edits);
  const size = result ?? planned;
  const resized = size.width !== info.width || size.height !== info.height;
  const failed = estimate.status === 'failed' ? estimate.error : undefined;

  function change(next: OutputOptions) {
    setPicked(true);
    setProblem('');
    setOptions(next);
  }

  async function run(kind: Task, keep: (result: Result, name: string) => Promise<unknown>) {
    if (task) return;
    setTask(kind);
    setProblem('');
    try {
      const made = await ready();
      await keep(made, editedName(item.name, current.format));
    } catch (error) {
      // A failed estimate is already shown in its own words; an aborted one was replaced.
      if (!['ImageError', 'AbortError'].includes((error as Error).name)) {
        setProblem(
          errorMessage(
            error,
            kind === 'save'
              ? 'Could not save. Try again.'
              : kind === 'share'
                ? 'Could not share. Use Export instead.'
                : 'Could not export. Try again.',
          ),
        );
      }
    } finally {
      setTask(undefined);
    }
  }

  const save = () =>
    run('save', async (made) => {
      const created = await saveBeside(item, made.blob, current.format);
      onClose();
      // The result takes the place of the screen it was made on.
      navigate(itemHref(created), { replace: true });
      toast('Saved');
    });
  const send = (mode: 'save' | 'share') => () =>
    run(mode === 'save' ? 'export' : 'share', async (made, name) => {
      if (await deliver(made.blob, name, mode)) onClose();
    });

  const unusable = !output || !!failed;

  return (
    <Sheet open={open} onClose={onClose} label="Save">
      <div className="flex flex-col gap-4 p-2">
        <h2 className="sr-only">Save</h2>
        <OutputFields
          options={current}
          onChange={change}
          formats={formats}
          found={current.limit === null ? undefined : result?.quality}
        />

        <div
          role="status"
          aria-busy={estimate.status === 'busy'}
          className="flex min-h-14 flex-col justify-center gap-1 border-t border-line pt-3"
        >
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
                  formatBytes(result.blob.size)
                ) : estimate.status === 'busy' ? (
                  <LoaderCircle
                    size={16}
                    className="animate-spin text-text-3"
                    role="img"
                    aria-label="Working"
                  />
                ) : (
                  <span className="text-text-3">–</span>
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
              {resultNotes(result, output, info.animated).map((note) => (
                <p key={note} className="text-sm text-text-2">
                  {note}
                </p>
              ))}
            </>
          )}
        </div>

        {problem && <ErrorText>{problem}</ErrorText>}
        <div className="flex gap-2">
          <Button
            variant="secondary"
            disabled={unusable}
            loading={task === 'share'}
            onClick={send('share')}
          >
            Share
          </Button>
          <Button
            variant="secondary"
            disabled={unusable}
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
