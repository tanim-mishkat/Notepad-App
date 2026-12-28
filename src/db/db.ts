import Dexie, { type EntityTable } from 'dexie';
import type { Item } from './types';

/** Stored shape: `parentKey` makes the root indexable (IndexedDB cannot index null). */
export type ItemRow = Item & { parentKey: string };

/** Write every `parentId` through this, so `parentKey` cannot drift from it. */
export const withParentKey = <T extends { parentId: string | null }>(row: T) => ({
  ...row,
  parentKey: row.parentId ?? '',
});

export interface BlobRow {
  id: string;
  blob: Blob;
}

class NotepadDB extends Dexie {
  declare items: EntityTable<ItemRow, 'id'>;
  declare blobs: EntityTable<BlobRow, 'id'>;

  constructor() {
    super('notepad');
    this.version(1).stores({
      items: 'id, parentKey, kind, editedAt, trashedAt, dirty, blobDirty',
      blobs: 'id',
    });
  }
}

export const db = new NotepadDB();
