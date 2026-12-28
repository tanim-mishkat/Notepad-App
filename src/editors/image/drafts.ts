// Edits that were left without being saved, kept for as long as the app stays open, so that
// leaving a picture by accident can be undone. Never written anywhere.
import type { EditState } from './edits';

let left: { id: string; state: EditState; wanted: boolean } | undefined;

/** Remembers what `id` was left with. */
export function leaveDraft(id: string, state: EditState) {
  left = { id, state, wanted: false };
}

/** Asks for the edits back the next time `id` is opened. */
export function wantDraft(id: string) {
  if (left?.id === id) left.wanted = true;
}

/** The edits asked back for `id`, if they are of this picture. Reading does not use them up. */
export function wantedDraft(id: string, source: EditState['source']): EditState | undefined {
  const { state } = left?.id === id && left.wanted ? left : {};
  return state?.source.width === source.width && state.source.height === source.height
    ? state
    : undefined;
}

export function dropDraft(id: string) {
  if (left?.id === id) left = undefined;
}
