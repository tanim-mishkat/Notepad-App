import { useId, type CSSProperties } from 'react';
import Segmented, { type Option } from '../../ui/Segmented';
import type { OutFormat } from './engine';
import NumberField from './NumberField';
import { FORMAT_LABELS, limitLabel, LIMITS, type OutputOptions } from './output';

interface Props {
  options: OutputOptions;
  onChange: (options: OutputOptions) => void;
  /** What this device can write. */
  formats: OutFormat[];
  /** The quality a limit ended at, once known. */
  found?: number;
  disabled?: boolean;
}

const LABEL = 'text-sm font-medium text-text-2';

const LIMIT_OPTIONS: Option<OutputOptions['limit']>[] = [
  { value: null, label: 'None' },
  ...LIMITS.map((value) => ({ value, label: limitLabel(value) })),
  { value: 'custom', label: 'Custom' },
];

/** Format, and either a quality or a size limit. Shared by one image and a batch. */
export default function OutputFields({ options, onChange, formats, found, disabled }: Props) {
  const qualityId = useId();
  const { format, quality, limit, customKb } = options;
  const lossless = format === 'png';
  const limited = limit !== null;
  const shown = lossless
    ? 'Lossless'
    : !limited
      ? quality
      : found === undefined
        ? 'Auto'
        : Math.round(found * 100);
  // Under a limit the slider shows where the engine ended up; nothing is lost without loss.
  const position = lossless ? 100 : typeof shown === 'number' ? shown : quality;

  return (
    <>
      <section>
        <h3 className={`${LABEL} pb-2`}>Format</h3>
        <Segmented
          label="Format"
          value={format}
          disabled={disabled}
          options={formats.map((value) => ({ value, label: FORMAT_LABELS[value] }))}
          onChange={(value) => onChange({ ...options, format: value })}
        />
      </section>

      <section>
        <div className={`flex justify-between ${LABEL}`}>
          <h3 id={qualityId}>Quality</h3>
          <span className="tabular-nums">{shown}</span>
        </div>
        <input
          type="range"
          className="range"
          aria-labelledby={qualityId}
          min={1}
          max={100}
          value={position}
          disabled={disabled || lossless || limited}
          style={{ '--fill': `${((position - 1) / 99) * 100}%` } as CSSProperties}
          onChange={(event) => onChange({ ...options, quality: Number(event.target.value) })}
        />
      </section>

      <section>
        <h3 className={`${LABEL} pb-2`}>Limit</h3>
        <Segmented
          label="Limit"
          value={limit}
          disabled={disabled}
          options={LIMIT_OPTIONS}
          onChange={(value) => onChange({ ...options, limit: value })}
        />
        {limit === 'custom' && (
          <NumberField
            label="Limit in kilobytes"
            suffix="KB"
            value={customKb}
            disabled={disabled}
            autoFocus
            className="mt-2"
            onChange={(digits) => onChange({ ...options, customKb: digits })}
          />
        )}
      </section>
    </>
  );
}
