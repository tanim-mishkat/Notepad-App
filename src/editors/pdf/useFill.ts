import { createContext, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { readForm, type FormField, type PdfError } from './engine';
import { answered, canFill, fitting, neighbour, type Value, type Values } from './fill';

export interface FillContextValue {
  fields: FormField[];
  values: Values;
  /** Whether the fields can be answered, or only show what was. */
  live: boolean;
  set: (name: string, value: Value) => void;
  /** The field to go to: whichever page has it takes the focus there. */
  wanted?: string;
  arrived: () => void;
  onFocus: (name: string) => void;
  /** To the field after or before `from`. False where there is none. */
  go: (from: string | undefined, by: 1 | -1) => boolean;
}

export const FillContext = createContext<FillContextValue | null>(null);

/** Every control of a field that is drawn now. */
export const controlsOf = (within: ParentNode, name: string) =>
  [...within.querySelectorAll<HTMLInputElement>('[data-field]')].filter(
    (control) => control.dataset.field === name,
  );

interface Given {
  blob: Blob;
  /** Whether the file has a form that may be asked for. */
  has: boolean;
  initial?: Values;
  busy: boolean;
  goTo: (page: number) => void;
  /** The file itself turned the reading down. */
  onRefused: (error: unknown) => void;
  onChange: () => void;
}

export function useFill({ blob, has, initial, busy, goTo, onRefused, onChange }: Given) {
  // Read once: a form the engine cannot fill is known for that only by asking.
  const [form, setForm] = useState<FormField[] | 'xfa'>();
  const [values, setValues] = useState<Values>(initial ?? {});
  const [current, setCurrent] = useState<string>();
  const [wanted, setWanted] = useState<string>();
  const now = useRef({ busy, goTo, onRefused, onChange });
  useEffect(() => {
    now.current = { busy, goTo, onRefused, onChange };
  });

  useEffect(() => {
    if (!has) return;
    let live = true;
    readForm(blob).then(
      (fields) => live && setForm(fields),
      (error: PdfError) => {
        if (!live) return;
        if (error.code === 'xfa') return setForm('xfa');
        // No fields to offer; a file that turns every change down says so itself.
        setForm([]);
        now.current.onRefused(error);
      },
    );
    return () => {
      live = false;
    };
  }, [blob, has]);

  const fields = useMemo(() => (Array.isArray(form) ? form : []), [form]);
  // Answers brought back are of the form as it is read now.
  const answers = useMemo(() => (form ? fitting(fields, values) : values), [form, fields, values]);

  const set = useCallback(
    (name: string, value: Value) => {
      if (now.current.busy) return;
      setValues((values) => answered(fields, values, name, value));
      now.current.onChange();
    },
    [fields],
  );

  const go = useCallback(
    (from: string | undefined, by: 1 | -1) => {
      const next = neighbour(fields, from, by);
      if (next) setWanted(next.name);
      return !!next;
    },
    [fields],
  );
  const arrived = useCallback(() => setWanted(undefined), []);
  // A field on a page that is not drawn is gone to; its page takes the focus when it is.
  useEffect(() => {
    const field = fields.find((one) => one.name === wanted);
    if (field && !controlsOf(document, field.name).length) now.current.goTo(field.page);
  }, [wanted, fields]);

  const open = fields.filter(canFill);
  const fill = useMemo(
    () => ({ fields, values: answers, set, wanted, arrived, onFocus: setCurrent, go }),
    [fields, answers, set, wanted, arrived, go],
  );

  return {
    fill,
    /** Not known yet, a form that cannot be filled here, or its fields. */
    form,
    fields,
    values: answers,
    changed: Object.keys(answers).length > 0,
    /** How many fields can be answered, and which of them is being. */
    count: open.length,
    at: open.findIndex((field) => field.name === current),
    current,
    go,
    reset: () => setValues({}),
  };
}
