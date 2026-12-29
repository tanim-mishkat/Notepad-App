// The image screen's unsaved edits, which belong to one picture's bytes and size.
import { wantedDraft as wanted } from '../drafts';
import type { EditState } from './edits';

export { dropDraft, leaveDraft, wantDraft } from '../drafts';

/** The edits asked back for `id`, if they are of this picture. Reading does not use them up. */
export const wantedDraft = (
  id: string,
  source: EditState['source'],
  bytes: Pick<Blob, 'size' | 'type'>,
): EditState | undefined =>
  wanted<EditState>(
    id,
    bytes,
    (state) => state.source.width === source.width && state.source.height === source.height,
  );
