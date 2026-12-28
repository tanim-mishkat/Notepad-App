export type Kind = 'folder' | 'note' | 'doc' | 'sheet' | 'pdf' | 'image' | 'file';

/** Kinds shown on the Home launcher, in display order. */
export const WORK_KINDS = ['note', 'pdf', 'doc', 'sheet', 'image'] as const;
export type WorkKind = (typeof WORK_KINDS)[number];

export interface Item {
  id: string;
  parentId: string | null;
  kind: Kind;
  name: string;
  mime: string | null;
  /** Bytes. Blob size for files, UTF-8 length for notes, 0 for folders. */
  size: number;
  /** Markdown text for notes; null for everything else. */
  content: string | null;
  pinned: boolean;
  createdAt: number;
  /** Client clock, ms. Drives ordering and last-write-wins. */
  editedAt: number;
  /** In the user-visible trash. */
  trashedAt: number | null;
  /** Deleted forever; kept as a tombstone until synced, hidden from every query. */
  deletedAt: number | null;
  /** 1 when the row has unsynced changes. Numeric so it can be indexed. */
  dirty: 0 | 1;
  /** 1 when the blob has unsynced changes. */
  blobDirty: 0 | 1;
}

export type SortKey = 'name' | 'edited' | 'size' | 'kind';

export interface NewItem {
  kind: Kind;
  /** Defaults to "Untitled"; made unique within the parent. */
  name?: string;
  parentId?: string | null;
  content?: string;
  blob?: Blob;
  mime?: string;
}

export type ItemPatch = Partial<Pick<Item, 'name' | 'content' | 'pinned' | 'parentId'>>;
