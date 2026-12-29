import { WORK_KINDS, type WorkKind } from '../db/types';

export type KindAction = 'new' | 'open' | 'images';

export interface KindConfig {
  label: string;
  /** The first one is primary. */
  actions: KindAction[];
  /** Shown when there are no files of this kind. */
  empty: string;
}

export const KINDS: Record<WorkKind, KindConfig> = {
  note: { label: 'Note', actions: ['new', 'open'], empty: 'Write your first note.' },
  pdf: {
    label: 'PDF',
    actions: ['open', 'images'],
    empty: 'Open a PDF from your device, or make one from images.',
  },
  // Doc and sheet get 'new' with their editors.
  doc: { label: 'Doc', actions: ['open'], empty: 'Open a doc from your device.' },
  sheet: { label: 'Sheet', actions: ['open'], empty: 'Open a sheet from your device.' },
  image: { label: 'Image', actions: ['open'], empty: 'Open an image from your device.' },
};

export const isWorkKind = (value: string): value is WorkKind =>
  (WORK_KINDS as readonly string[]).includes(value);
