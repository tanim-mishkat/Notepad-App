import { useEffect, useState } from 'react';
import type { Item } from '../../db';
import ErrorText from '../../ui/ErrorText';
import Sheet from '../../ui/Sheet';
import SaveRow from '../SaveRow';
import SizeChange, { Arrow } from '../SizeChange';
import { useDelivery } from '../useDelivery';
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

/** What gets past an estimate that failed, where there is something. */
const WAYS_OUT: Partial<Record<ImageErrorCode, string>> = {
  'too-large': ' Set a limit or resize it.',
  'format-limit': ' Pick another format or set a limit.',
};

const dimensions = ({ width, height }: { width: number; height: number }) => `${width} × ${height}`;

/** Room for the lines of the result, so the sheet keeps its height while one is made. */
const ROOM = ['min-h-12', 'min-h-18', 'min-h-24'];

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

  useEffect(() => {
    let active = true;
    void supportedOutputs().then((supported) => active && setFormats(supported));
    return () => {
      active = false;
    };
  }, []);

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

  const name = (edited ? editedName : convertedName)(item.name, current.format);
  const { task, problem, clearProblem, save, send } = useDelivery<Result>({
    open,
    busy,
    ready,
    fileOf: (wanted) => ({ blob: wanted.blob, name }),
    keep: (wanted) => saveBeside(item, wanted.blob, current.format, edited),
    onDelivered: () => onDelivered?.(edits),
    onClose,
  });

  function change(next: OutputOptions) {
    setPicked(true);
    clearProblem();
    setOptions(next);
  }

  const unusable = !output || !!failed;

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
                <SizeChange from={blob.size} to={result?.blob.size} busy={busy} />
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
        <SaveRow
          unusable={unusable}
          busy={busy}
          task={task}
          onShare={send('share')}
          onExport={send('save')}
          onSave={save}
        />
      </div>
    </Sheet>
  );
}
