import { createItem, getItem, type Item } from '../../db';

/** The folder of `original`, unless it was trashed meanwhile: that must not get a live file. */
async function folderOf(original: Item): Promise<string | null> {
  const parent = original.parentId === null ? undefined : await getItem(original.parentId);
  return parent?.kind === 'folder' && parent.trashedAt === null ? parent.id : null;
}

/** A new PDF next to `original`, which is never written to. The folder makes the name unique. */
export const savePdfBeside = async (original: Item, blob: Blob, name: string): Promise<Item> =>
  createItem({
    kind: 'pdf',
    name,
    parentId: await folderOf(original),
    blob,
    mime: 'application/pdf',
  });

/** A page as a new image next to the PDF it came from. */
export const saveImageBeside = async (
  original: Item,
  blob: Blob,
  name: string,
  format: 'jpeg' | 'png',
): Promise<Item> =>
  createItem({
    kind: 'image',
    name,
    parentId: await folderOf(original),
    blob,
    mime: `image/${format}`,
  });
