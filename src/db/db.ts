import Dexie, { type EntityTable } from 'dexie';
import type { Item } from './types';

/** The version of a row handed to the server in the last push. */
export interface SentVersion {
  editedAt: number;
  blobPath: string | null;
  /** Becomes the row's `contentBase` once the server has this version. */
  contentBase: string;
  /** Fingerprint of everything sent, to recognise the version when it comes back. */
  stamp: string;
}

/** Sync bookkeeping, internal to `src/db` and `src/sync`. A missing field means null / 0. */
export interface SyncFields {
  /** Server revision this row was last in sync with; null = never pushed. */
  rev?: number | null;
  /** Storage path of the bytes the server has for this row. */
  blobPath?: string | null;
  /** 1 = the bytes exist in the cloud but are not on this device yet. */
  needsBlob?: 0 | 1;
  /** Fingerprint of the content at `rev`, to tell which side changed the text since. */
  contentBase?: string | null;
  /** Set while a push is unconfirmed, so its lost reply is not mistaken for a conflict. */
  sent?: SentVersion | null;
}

export type SyncedItem = Item & SyncFields;

/** Stored shape: `parentKey` makes the root indexable (IndexedDB cannot index null). */
export type ItemRow = SyncedItem & { parentKey: string };

/** Write every `parentId` through this, so `parentKey` cannot drift from it. */
export const withParentKey = <T extends { parentId: string | null }>(row: T) => ({
  ...row,
  parentKey: row.parentId ?? '',
});

export interface BlobRow {
  id: string;
  blob: Blob;
}

export interface MetaRow {
  key: string;
  value: unknown;
}

class NotepadDB extends Dexie {
  declare items: EntityTable<ItemRow, 'id'>;
  declare blobs: EntityTable<BlobRow, 'id'>;
  declare meta: EntityTable<MetaRow, 'key'>;

  constructor() {
    super('notepad');
    this.version(1).stores({
      items:
        'id, parentKey, kind, editedAt, trashedAt, dirty, blobDirty, needsBlob, [dirty+editedAt], [id+rev]',
      blobs: 'id',
      meta: 'key',
    });
  }
}

export const db = new NotepadDB();
