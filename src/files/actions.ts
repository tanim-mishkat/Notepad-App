import { navigate } from 'wouter/use-browser-location';
import { convert, formatOf, type Format } from '../convert/registry';
import {
  baseName,
  createItem,
  duplicateItem,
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

/** The item and its bytes, with an open editor saved first. Toasts why when there are none. */
async function readItem(id: string): Promise<{ item: Item; blob: Blob } | undefined> {
  const unsaved = await flushOpenEditor(id);
  const item = await getItem(id);
  if (!item) return void toast('That item is gone. Go back and pick another.');

  let blob =
    item.kind === 'note'
      ? new Blob([unsaved ?? item.content ?? ''], { type: 'text/markdown' })
      : await getBlob(id);
  if (!blob && item.size > 0 && isSyncConfigured) {
    if (item.size > MAX_UPLOAD_BYTES) return void toast(TOO_LARGE_ELSEWHERE);
    try {
      blob = await fetchBlob(id);
    } catch (error) {
      return void toast(fetchProblem(error));
    }
  }
  if (!blob) return void toast('This file is empty. Import it again.');
  return { item, blob };
}

/** A note's file name says what it holds. */
function fileName({ kind, name }: Item): string {
  if (kind !== 'note') return name;
  const format = formatOf(name);
  if (format === 'md') return name;
  return `${format === 'txt' ? baseName(name) : name}.md`;
}

const asFile = ({ item, blob }: { item: Item; blob: Blob }) =>
  new File([blob], fileName(item), { type: blob.type });

/** Hands bytes to the device and says so. Resolves false if the user cancelled. */
export async function deliver(blob: Blob, name: string, mode: 'share' | 'save') {
  const done = await (mode === 'share' ? shareFile(blob, name) : saveFile(blob, name));
  if (done) toast(done === 'shared' ? 'Shared' : 'Saved');
  return !!done;
}

export async function exportItem(id: string, mode: 'share' | 'save') {
  try {
    const source = await readItem(id);
    if (!source) return;
    const { item, blob } = source;
    // A text note keeps its own extension when shared as it is.
    const name = item.kind === 'note' && formatOf(item.name) === 'txt' ? item.name : fileName(item);
    await deliver(blob, name, mode);
  } catch (error) {
    toastError(
      error,
      mode === 'share' ? 'Could not share. Use Save copy instead.' : 'Could not save. Try again.',
    );
  }
}

export async function exportAs(id: string, to: Format) {
  try {
    const source = await readItem(id);
    if (!source) return;
    const output = await convert(asFile(source), to);
    if (await saveFile(output, output.name)) toast('Saved');
  } catch (error) {
    toastError(error, 'Could not export this file.');
  }
}

/**
 * Adds a note beside the item and opens it, unless the user has moved on by then.
 * The item itself is not changed.
 */
export async function saveAsNote(id: string, waiting: () => boolean = () => true) {
  try {
    const source = await readItem(id);
    if (!source) return;
    const { item } = source;
    const content = await (await convert(asFile(source), 'md')).text();
    const name = baseName(item.name);
    const note = await createItem({ kind: 'note', name, parentId: item.parentId, content });
    if (waiting()) navigate(itemHref(note), { state: { inApp: true } });
    else toast('Saved as a note');
  } catch (error) {
    toastError(error, 'Could not save this as a note.');
  }
}
