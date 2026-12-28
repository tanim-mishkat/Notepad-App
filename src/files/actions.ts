import {
  createItem,
  duplicateItem,
  extOf,
  getBlob,
  getItem,
  importFiles,
  MAX_UPLOAD_BYTES,
  restoreItems,
  trashItems,
  type Item,
  type NewItem,
} from '../db';
import { flushOpenEditor } from '../app/autosave';
import { fetchBlob, fetchProblem, TOO_LARGE_ELSEWHERE } from '../app/syncControl';
import { pickFiles, saveFile, shareFile } from '../platform';
import { isSyncConfigured } from '../sync/config';
import { toast } from '../ui/toast';
import { errorMessage, isQuotaError, toastError } from './errors';

export const itemHref = (item: Item) =>
  item.kind === 'folder' ? `/files/${item.id}` : `/open/${item.id}`;

export async function create(input: NewItem): Promise<Item | undefined> {
  try {
    return await createItem(input);
  } catch (error) {
    toastError(error, 'Could not create that. Try again.');
  }
}

/** Returns what was imported; files that failed are reported in one toast. */
export async function importInto(files: File[], parentId: string | null = null): Promise<Item[]> {
  if (!files.length) return [];
  try {
    const { created, failed } = await importFiles(files, parentId);
    if (failed.length) {
      const count = `${failed.length} ${failed.length === 1 ? 'file' : 'files'} could not be imported.`;
      const full = failed.find(({ error }) => isQuotaError(error));
      toast(full ? errorMessage(full.error, count) : count);
    }
    return created;
  } catch (error) {
    toastError(error, 'Could not import. Try again.');
    return [];
  }
}

/** Must be called straight from a click, so the picker is allowed to open. */
export async function pickAndImport(accept?: string, parentId: string | null = null) {
  return importInto(await pickFiles({ accept, multiple: true }), parentId);
}

export async function trashWithUndo(ids: string[]) {
  try {
    await trashItems(ids);
    toast(ids.length > 1 ? `${ids.length} items deleted` : 'Deleted', {
      label: 'Undo',
      run: () => void restoreItems(ids).catch((error) => toastError(error, 'Could not undo.')),
    });
  } catch (error) {
    toastError(error, 'Could not delete. Try again.');
  }
}

export async function duplicate(id: string) {
  try {
    if ((await flushOpenEditor(id)) !== undefined) {
      return toast('The note could not be saved yet. Try again.');
    }
    await duplicateItem(id);
    toast('Duplicated');
  } catch (error) {
    // Bytes that only another device has cannot be fetched by opening the file.
    const missing = error instanceof Error && error.message === 'File not downloaded yet';
    const size = missing ? ((await getItem(id).catch(() => undefined))?.size ?? 0) : 0;
    if (size > MAX_UPLOAD_BYTES) return toast(TOO_LARGE_ELSEWHERE);
    toastError(error, 'Could not duplicate. Try again.');
  }
}

export async function exportItem(id: string, mode: 'share' | 'save') {
  try {
    // Saves an open editor first, so the export has the text on screen.
    const unsaved = await flushOpenEditor(id);
    const item = await getItem(id);
    if (!item) return toast('That item is gone. Go back and pick another.');

    const isNote = item.kind === 'note';
    let blob = isNote
      ? new Blob([unsaved ?? item.content ?? ''], { type: 'text/markdown' })
      : await getBlob(id);
    if (!blob && item.size > 0 && isSyncConfigured) {
      if (item.size > MAX_UPLOAD_BYTES) return toast(TOO_LARGE_ELSEWHERE);
      try {
        blob = await fetchBlob(id);
      } catch (error) {
        return toast(fetchProblem(error));
      }
    }
    if (!blob) return toast('This file is empty. Import it again.');

    const isText = ['md', 'markdown', 'txt'].includes(extOf(item.name));
    const name = isNote && !isText ? `${item.name}.md` : item.name;
    // False means the user cancelled, which needs no message.
    const done = await (mode === 'share' ? shareFile(blob, name) : saveFile(blob, name));
    if (done) toast(done === 'shared' ? 'Shared' : 'Saved');
  } catch (error) {
    toastError(
      error,
      mode === 'share' ? 'Could not share. Use Save copy instead.' : 'Could not save. Try again.',
    );
  }
}
