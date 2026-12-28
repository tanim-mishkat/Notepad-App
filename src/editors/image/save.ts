import { createItem, getItem, type Item } from '../../db';
import type { OutFormat } from './engine';
import { convertedName, editedName } from './output';

/**
 * A new image next to `original`, which is never written to. Named as edited when it was;
 * a conversion keeps the name, which the folder makes unique.
 */
export async function saveBeside(
  original: Item,
  blob: Blob,
  format: OutFormat,
  edited: boolean,
): Promise<Item> {
  // A folder that was trashed meanwhile must not get a live file.
  const parent = original.parentId === null ? undefined : await getItem(original.parentId);
  const parentId = parent?.kind === 'folder' && parent.trashedAt === null ? parent.id : null;
  return createItem({
    kind: 'image',
    name: (edited ? editedName : convertedName)(original.name, format),
    parentId,
    blob,
    mime: `image/${format}`,
  });
}
