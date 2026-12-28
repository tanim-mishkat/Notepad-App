import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { isNative } from './env';
import { safeFileName } from './name';

type PickerWindow = Window & {
  showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;
};

const CHUNK_BYTES = 768 * 1024;
const EXPORT_DIR = 'share';
/** Export folders still being written or shared; cleanup must leave them alone. */
const inUse = new Set<string>();

const errorName = (error: unknown) => (error as Error | undefined)?.name;

/** Resolves false if the user cancelled. */
export async function saveFile(blob: Blob, filename: string): Promise<boolean> {
  const name = safeFileName(filename);
  if (isNative) return shareNative(blob, name);

  const host = window as PickerWindow;
  if (!host.showSaveFilePicker) return download(blob, name);

  let handle: FileSystemFileHandle;
  try {
    handle = await host.showSaveFilePicker({ suggestedName: name });
  } catch (error) {
    if (errorName(error) === 'AbortError') return false;
    // Thrown when the click that started a slow export has expired.
    if (errorName(error) === 'SecurityError') return download(blob, name);
    throw error;
  }
  const writable = await handle.createWritable();
  try {
    await writable.write(blob);
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => {});
    throw error;
  }
  return true;
}

type ShareResult = 'shared' | 'saved' | false;

/** Saves instead when the browser cannot share the file. Resolves false if the user cancelled. */
export async function shareFile(blob: Blob, filename: string): Promise<ShareResult> {
  const name = safeFileName(filename);
  if (isNative) return (await shareNative(blob, name)) && 'shared';

  const saveInstead = async (): Promise<ShareResult> => (await saveFile(blob, name)) && 'saved';
  const data = { files: [new File([blob], name, { type: blob.type })] };
  if (!navigator.canShare?.(data)) return saveInstead();
  try {
    await navigator.share(data);
  } catch (error) {
    if (errorName(error) === 'AbortError') return false;
    if (errorName(error) === 'NotAllowedError') return saveInstead();
    throw error;
  }
  return 'shared';
}

function download(blob: Blob, name: string): boolean {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  // Revoking at once can cancel the download.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return true;
}

async function shareNative(blob: Blob, name: string): Promise<boolean> {
  // A folder per export, so two exports of the same name cannot corrupt each other.
  const id = crypto.randomUUID();
  inUse.add(id);
  try {
    await removeOldExports();
    const file = { path: `${EXPORT_DIR}/${id}/${name}`, directory: Directory.Cache };
    // Written in chunks to keep memory use and bridge messages small.
    const first = await toBase64(blob.slice(0, CHUNK_BYTES));
    await Filesystem.writeFile({ ...file, data: first, recursive: true });
    for (let at = CHUNK_BYTES; at < blob.size; at += CHUNK_BYTES) {
      const data = await toBase64(blob.slice(at, at + CHUNK_BYTES));
      await Filesystem.appendFile({ ...file, data });
    }

    const { uri } = await Filesystem.getUri(file);
    try {
      await Share.share({ files: [uri] });
    } catch (error) {
      if (/cancel/i.test((error as Error).message)) return false;
      throw error;
    }
    return true;
  } finally {
    inUse.delete(id);
  }
}

/** Best effort: the folder may not exist yet, and a failed delete only wastes cache space. */
async function removeOldExports(): Promise<void> {
  try {
    const directory = Directory.Cache;
    const { files } = await Filesystem.readdir({ path: EXPORT_DIR, directory });
    await Promise.allSettled(
      files
        .filter((entry) => !inUse.has(entry.name))
        .map((entry) =>
          Filesystem.rmdir({ path: `${EXPORT_DIR}/${entry.name}`, directory, recursive: true }),
        ),
    );
  } catch {
    // Nothing to clean up.
  }
}

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      const url = reader.result as string;
      const start = url.indexOf(';base64,');
      resolve(start < 0 ? '' : url.slice(start + ';base64,'.length));
    };
    reader.readAsDataURL(blob);
  });
}
