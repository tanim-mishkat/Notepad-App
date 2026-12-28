import type { Kind, OutgoingItem, RemoteItem } from '../db';
import { storable } from '../db/text';

/** A local version to push. `baseRev` is the server revision it was made from; null = new. */
export type PushItem = OutgoingItem & { baseRev: number | null };

/** The synced columns of `public.items`. */
interface WireFields {
  id: string;
  parent_id: string | null;
  kind: Kind;
  name: string;
  mime: string | null;
  size: number;
  content: string | null;
  pinned: boolean;
  created_at: number;
  edited_at: number;
  trashed_at: number | null;
  deleted_at: number | null;
  blob_path: string | null;
}

export type WireItem = WireFields & { rev: number };
export type WirePush = WireFields & { base_rev: number | null };

export const COLUMNS =
  'id,parent_id,kind,name,mime,size,content,pinned,created_at,edited_at,trashed_at,deleted_at,blob_path,rev';

export const fromWire = (row: WireItem): RemoteItem => ({
  id: row.id,
  parentId: row.parent_id,
  kind: row.kind,
  name: row.name,
  mime: row.mime,
  size: row.size,
  content: row.content,
  pinned: row.pinned,
  createdAt: row.created_at,
  editedAt: row.edited_at,
  trashedAt: row.trashed_at,
  deletedAt: row.deleted_at,
  blobPath: row.blob_path,
  rev: row.rev,
});

export const toWire = (item: PushItem): WirePush => ({
  id: item.id,
  parent_id: item.parentId,
  kind: item.kind,
  name: storable(item.name),
  mime: item.mime,
  size: item.size,
  content: item.content && storable(item.content),
  pinned: item.pinned,
  created_at: item.createdAt,
  edited_at: item.editedAt,
  trashed_at: item.trashedAt,
  deleted_at: item.deletedAt,
  blob_path: item.blobPath,
  base_rev: item.baseRev,
});
