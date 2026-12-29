import { useContext, useEffect, useRef, type CSSProperties, type KeyboardEvent } from 'react';
import {
  asButtons,
  controlsOn,
  labelOf,
  letterSize,
  optionLabel,
  valueOf,
  type Control,
} from './fill';
import type { LayerProps } from './PageView';
import { controlsOf, FillContext, type FillContextValue } from './useFill';

/**
 * Fields are laid out this many times their size and scaled down: their letters are then
 * never so small that a phone zooms in to type them.
 */
const FIELD_SCALE = 4;

function Field({
  control,
  view,
  fill,
}: {
  control: Control;
  view: number;
  fill: FillContextValue;
}) {
  const { field, widget, n } = control;
  const { rect } = widget;
  const value = valueOf(field, fill.values);
  const style: CSSProperties = {
    left: rect.x * view,
    top: rect.y * view,
    width: rect.width * FIELD_SCALE,
    height: rect.height * FIELD_SCALE,
    fontSize: letterSize(rect.height, field.multiline) * FIELD_SCALE,
    transform: `scale(${view / FIELD_SCALE})`,
    ['--k' as string]: FIELD_SCALE / view,
  };
  const common = {
    className: 'pdf-field',
    style,
    'data-field': field.name,
    'data-locked': field.readOnly || undefined,
    'aria-label': labelOf(field),
    disabled: !fill.live || field.readOnly,
    onFocus: () => fill.onFocus(field.name),
  };

  if (field.kind === 'checkbox') {
    return (
      <input
        type="checkbox"
        {...common}
        checked={value === true}
        onChange={(event) => fill.set(field.name, event.target.checked)}
      />
    );
  }
  if (field.kind === 'radio' && asButtons(field)) {
    return (
      <input
        type="radio"
        {...common}
        // One group, whatever pages its buttons are on.
        name={`pdf-field-${field.name}`}
        aria-label={optionLabel(field, widget.option!)}
        data-option={widget.option}
        checked={value === widget.option}
        onChange={() => fill.set(field.name, widget.option!)}
      />
    );
  }
  if (field.kind === 'text') {
    const text = {
      ...common,
      value: String(value),
      maxLength: field.maxLength,
      autoComplete: 'off',
    };
    return field.multiline ? (
      <textarea {...text} onChange={(event) => fill.set(field.name, event.target.value)} />
    ) : (
      <input
        type="text"
        enterKeyHint="next"
        {...text}
        onChange={(event) => fill.set(field.name, event.target.value)}
      />
    );
  }
  const options = field.options ?? [];
  const chosen = [value].flat().map(String);
  // What was typed into a list that takes typing is still shown as its answer.
  const extra = chosen.filter((one) => one && !options.some((option) => option.value === one));
  return (
    <select
      {...common}
      key={n}
      multiple={field.multiple}
      value={field.multiple ? chosen : (chosen[0] ?? '')}
      onChange={(event) =>
        fill.set(
          field.name,
          field.multiple
            ? [...event.target.selectedOptions].map((option) => option.value)
            : event.target.value,
        )
      }
    >
      {!field.multiple && <option value="" />}
      {[...extra.map((one) => ({ value: one, label: one })), ...options].map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

function Layer({ page, view, fill }: LayerProps & { fill: FillContextValue }) {
  const root = useRef<HTMLDivElement>(null);
  const { wanted, arrived, go } = fill;

  // Whenever it is drawn: the field that is wanted may only now be on this page.
  useEffect(() => {
    if (!wanted || !root.current) return;
    const controls = controlsOf(root.current, wanted);
    // Of a group, the button that is its answer.
    const control = controls.find((one) => one.checked) ?? controls[0];
    if (!control) return;
    control.focus();
    arrived();
  });

  // Tab and Enter go the form's own way, across the pages; past its ends they go on as usual.
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target as HTMLInputElement;
    const name = target.dataset.field;
    if (!name || event.ctrlKey || event.metaKey || event.altKey) return;
    const enter = event.key === 'Enter' && target.matches('input[type="text"]');
    if (event.key !== 'Tab' && !enter) return;
    if (go(name, event.shiftKey ? -1 : 1)) event.preventDefault();
  }

  return (
    <div
      ref={root}
      className="pdf-layer pdf-fields"
      data-live={fill.live || undefined}
      onKeyDown={onKeyDown}
    >
      {controlsOn(fill.fields, page).map((control) => (
        <Field
          key={`${control.field.name}/${control.n}`}
          control={control}
          view={view}
          fill={fill}
        />
      ))}
    </div>
  );
}

/** The form's fields of one page as real controls over it, to be answered in place. */
export default function FillLayer(props: LayerProps) {
  const fill = useContext(FillContext);
  return fill && <Layer {...props} fill={fill} />;
}
