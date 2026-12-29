import { createContext, useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { pickFiles } from '../../platform';
import { toast } from '../../ui/toast';
import type { Size } from './engine';
import {
  colourOf,
  HIGHLIGHT_INKS,
  markupReducer,
  noMarks,
  PEN_INKS,
  placeBox,
  recoloured,
  stampOf,
  step,
  stepsFor,
  STROKE_WIDTHS,
  TEXT_SIZES,
  weighted,
  weightOf,
  withMarks,
  type DrawTool,
  type Ink,
  type MarkupAction,
  type MarkupState,
  type Placed,
  type ShapeKind,
  type Signature,
} from './markup';
import { pictureSize } from './picture';

/** Text being typed on a page: a new mark, or one that is there. */
export interface TextDraft {
  id?: number;
  page: number;
  x: number;
  y: number;
  text: string;
  size: number;
  color: string;
}

/** What the next mark of each kind is made with. */
export interface Styles {
  text: { color: string; size: number };
  draw: { color: string; width: number };
  highlight: string;
  shape: { color: string; width: number; kind: ShapeKind };
}

const STYLES: Styles = {
  text: { color: PEN_INKS[0]!.value, size: 14 },
  draw: { color: PEN_INKS[0]!.value, width: 2 },
  highlight: HIGHLIGHT_INKS[0]!.value,
  shape: { color: PEN_INKS[1]!.value, width: 2, kind: 'rect' },
};

/** A place in the document: where a picture or a signature is put down. */
export interface Place {
  page: number;
  x: number;
  y: number;
}

/** What the bar offers for the mark or the tool in hand. */
export interface Options {
  inks?: Ink[];
  color?: string;
  /** Text has a size, a line a width. */
  weight?: { value: number; steps: number[]; of: 'size' | 'width' };
  shape?: ShapeKind;
  /** The selected mark, which can be deleted. */
  mark?: Placed;
}

export interface Markup {
  state: MarkupState;
  act: (action: MarkupAction, done?: string) => void;
  tool?: DrawTool;
  /** Takes a tool up, or puts down the one in hand. */
  choose: (tool?: DrawTool) => void;
  /** Changes the tool and nothing else. */
  setTool: (tool?: DrawTool) => void;
  styles: Styles;
  editing?: TextDraft;
  edit: (draft: TextDraft) => void;
  /** Ends the typing: what was typed becomes the mark. */
  commit: () => void;
  urlOf: (image: Blob) => string;
}

export interface MarkupContextValue extends Markup {
  /** Whether the marks can be worked on, or are only shown. */
  live: boolean;
}

export const MarkupContext = createContext<MarkupContextValue | null>(null);

interface Given {
  initial?: Placed[];
  /** Nothing changes under a write. */
  busy: boolean;
  say: (text: string) => void;
  /** The middle of what is seen of the pages. */
  where: () => Place | undefined;
  pages: Size[];
  onChange: () => void;
}

export function useMarkup({ initial, busy, say, where, pages, onChange }: Given) {
  const [state, dispatch] = useReducer(markupReducer, initial, (marks) =>
    marks?.length ? withMarks(marks) : noMarks,
  );
  const [tool, setTool] = useState<DrawTool>();
  const [styles, setStyles] = useState(STYLES);
  const [editing, setEditing] = useState<TextDraft>();
  // What the handlers work from: several things can happen before the screen is drawn again.
  const now = useRef({ state, editing, busy, say, where, pages, onChange });
  useEffect(() => {
    Object.assign(now.current, { state, editing, busy, say, where, pages, onChange });
  });

  const act = useCallback((action: MarkupAction, done?: string) => {
    const { state, busy, say, onChange } = now.current;
    if (busy) return;
    const next = markupReducer(state, action);
    // What changed nothing is not announced as done.
    if (next === state) return;
    now.current.state = next;
    dispatch(action);
    if (action.type !== 'select') onChange();
    if (done) say(done);
  }, []);

  const edit = useCallback((draft: TextDraft) => {
    now.current.editing = draft;
    setEditing(draft);
  }, []);

  const commit = useCallback(() => {
    const draft = now.current.editing;
    if (!draft) return;
    now.current.editing = undefined;
    setEditing(undefined);
    const { id, ...rest } = draft;
    const mark = { type: 'text' as const, ...rest, text: rest.text.trimEnd() };
    const empty = !mark.text.trim();
    // Text that was never typed is not a mark; text that was emptied is one no longer.
    if (id === undefined && empty) return;
    if (id === undefined) act({ type: 'add', mark, select: true }, 'Text added');
    else if (empty) act({ type: 'remove', id }, 'Deleted');
    else act({ type: 'change', id, mark });
    setTool(undefined);
  }, [act]);

  const choose = useCallback(
    (wanted?: DrawTool) => {
      commit();
      act({ type: 'select' });
      setTool((tool) => (tool === wanted ? undefined : wanted));
    },
    [act, commit],
  );

  // Pictures are shown from their own bytes, for as long as the screen is.
  const urls = useRef(new Map<Blob, string>());
  const urlOf = useCallback((image: Blob) => {
    if (!urls.current.has(image)) urls.current.set(image, URL.createObjectURL(image));
    return urls.current.get(image)!;
  }, []);
  useEffect(() => {
    const all = urls.current;
    return () => all.forEach((url) => URL.revokeObjectURL(url));
  }, []);

  /** Something of `natural` shape, put in the middle of what is seen. */
  function spot(natural: Size, share: number) {
    const { where, pages } = now.current;
    const at = where() ?? { page: 0, x: pages[0]!.width / 2, y: pages[0]!.height / 2 };
    return { page: at.page, box: placeBox(natural, pages[at.page]!, [at.x, at.y], share) };
  }

  async function addPicture() {
    commit();
    const [file] = await pickFiles({ accept: 'image/*' });
    if (!file) return;
    let natural: Size;
    try {
      natural = await pictureSize(file);
    } catch {
      return toast('That picture could not be read');
    }
    const { page, box } = spot(natural, 0.4);
    setTool(undefined);
    act({ type: 'add', mark: { type: 'image', page, ...box, image: file }, select: true }, 'Added');
  }

  function addSignature(sign: Signature) {
    commit();
    const { page, box } = spot(sign, 0.35);
    setTool(undefined);
    const mark = stampOf(sign, page, box, PEN_INKS[0]!.value);
    act({ type: 'add', mark, select: true }, 'Signature added');
  }

  const selected = state.marks.find((mark) => mark.id === state.selected);

  /** What can be chosen now: for the selected mark, or else for the tool in hand. */
  function options(): Options {
    if (editing) {
      const { color, size } = editing;
      return { inks: PEN_INKS, color, weight: { value: size, steps: TEXT_SIZES, of: 'size' } };
    }
    if (selected) {
      const weight = weightOf(selected);
      return {
        mark: selected,
        inks:
          selected.type === 'image'
            ? undefined
            : selected.type === 'highlight'
              ? HIGHLIGHT_INKS
              : PEN_INKS,
        color: colourOf(selected),
        weight:
          weight === undefined
            ? undefined
            : {
                value: weight,
                steps: stepsFor(selected),
                of: selected.type === 'text' ? 'size' : 'width',
              },
      };
    }
    if (tool === 'text') {
      const { color, size } = styles.text;
      return { inks: PEN_INKS, color, weight: { value: size, steps: TEXT_SIZES, of: 'size' } };
    }
    if (tool === 'draw') {
      const { color, width } = styles.draw;
      return { inks: PEN_INKS, color, weight: { value: width, steps: STROKE_WIDTHS, of: 'width' } };
    }
    if (tool === 'highlight') return { inks: HIGHLIGHT_INKS, color: styles.highlight };
    if (tool === 'shape') return { shape: styles.shape.kind };
    return {};
  }

  /** The next mark of the kind is made as the last one was left. */
  function remember(type: Placed['type'] | DrawTool, color?: string, weight?: number) {
    setStyles((styles) => {
      if (type === 'text') {
        return {
          ...styles,
          text: { color: color ?? styles.text.color, size: weight ?? styles.text.size },
        };
      }
      if (type === 'ink' || type === 'draw') {
        return {
          ...styles,
          draw: { color: color ?? styles.draw.color, width: weight ?? styles.draw.width },
        };
      }
      if (type === 'highlight') return { ...styles, highlight: color ?? styles.highlight };
      if (type === 'shape') {
        const { shape } = styles;
        return {
          ...styles,
          shape: { ...shape, color: color ?? shape.color, width: weight ?? shape.width },
        };
      }
      return styles;
    });
  }

  function setColour(value: string) {
    // Where a tap leaves the keyboard up, the text being typed is what changes.
    if (editing) {
      edit({ ...editing, color: value });
      return remember('text', value);
    }
    if (selected) {
      act({ type: 'change', id: selected.id, mark: recoloured(selected, value) });
      return remember(selected.type, value);
    }
    if (tool) remember(tool, value);
  }

  function setWeight(by: 1 | -1) {
    if (editing) {
      const size = step(TEXT_SIZES, editing.size, by);
      edit({ ...editing, size });
      return remember('text', undefined, size);
    }
    if (selected) {
      const value = step(stepsFor(selected), weightOf(selected)!, by);
      act({ type: 'change', id: selected.id, mark: weighted(selected, value) });
      return remember(selected.type, undefined, value);
    }
    if (tool === 'text') remember('text', undefined, step(TEXT_SIZES, styles.text.size, by));
    if (tool === 'draw') remember('draw', undefined, step(STROKE_WIDTHS, styles.draw.width, by));
  }

  const setShape = (kind: ShapeKind) =>
    setStyles((styles) => ({ ...styles, shape: { ...styles.shape, kind } }));

  const markup: Markup = {
    state,
    act,
    tool,
    choose,
    setTool,
    styles,
    editing,
    edit,
    commit,
    urlOf,
  };

  /** As it is when a write is turned down: nothing made, nothing in hand. */
  function reset() {
    now.current.state = noMarks;
    now.current.editing = undefined;
    dispatch({ type: 'reset' });
    setEditing(undefined);
    setTool(undefined);
  }

  return {
    ...markup,
    markup,
    /** The marks as they are this moment, ahead of the screen being drawn. */
    current: () => now.current.state.marks,
    reset,
    selected,
    options: options(),
    setColour,
    setWeight,
    setShape,
    addPicture,
    addSignature,
  };
}
