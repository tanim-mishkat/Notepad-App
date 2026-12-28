import { StorageApiError } from '@supabase/supabase-js';
import type { Kind, RemoteItem } from '../db';
import type { Connection } from './client';
import { COLUMNS, fromWire, toWire, type PushItem, type WireItem } from './wire';

/** Position in the server's change order. */
export interface Cursor {
  updatedAt: string;
  id: string;
}

/** A changed item, without its content. */
export interface Change {
  id: string;
  rev: number;
  kind: Kind;
  size: number;
}

export interface PushResult {
  id: string;
  rev: number | null;
  applied: boolean;
  /** Set when the server cannot store this row as it is. */
  error?: string;
}

/** One file failed; others may still go through. Any other error stops the run. */
export class FileError extends Error {}

export interface Remote {
  /** The user signed in at this moment. */
  getUserId(): Promise<string | undefined>;
  listChanges(
    cursor: Cursor | null,
    limit: number,
  ): Promise<{ changes: Change[]; cursor: Cursor | null }>;
  fetch(ids: string[]): Promise<RemoteItem[]>;
  /** Fails if the signed-in user is not `userId`. */
  push(items: PushItem[], userId: string): Promise<PushResult[]>;
  /** Fails if the path is taken. */
  upload(path: string, blob: Blob): Promise<void>;
  /** Null when there is no such file. */
  download(path: string): Promise<Blob | null>;
  remove(paths: string[]): Promise<void>;
  /** Aborts all requests, now and from now on. */
  close(): void;
}

// Bad data (22, 23), over a server limit (54, 413) or too slow (57014): a smaller batch may pass.
const isRowError = (code: string, status: number) =>
  status === 413 || /^(22|23|54|57014)/.test(code);

function toFileError(error: Error): Error {
  const isFileProblem =
    error instanceof StorageApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![401, 429].includes(error.status) &&
    // An expired token is reported with status 400.
    !/jwt|"exp"/i.test(error.message);
  return isFileProblem ? new FileError(error.message) : error;
}

const isNotFound = (error: Error) =>
  error instanceof StorageApiError &&
  (error.status === 404 || error.statusCode === '404' || error.code === 'NoSuchKey');

export function createRemote({ client, getUserId, close }: Connection): Remote {
  const files = () => client.storage.from('files');

  async function push(batch: PushItem[], userId: string): Promise<PushResult[]> {
    const { data, error, status } = await client.rpc('push_items', {
      rows: batch.map(toWire),
      expected_user: userId,
    });
    if (!error) return data as PushResult[];
    if (!isRowError(error.code, status)) throw error;
    if (batch.length === 1) {
      return [{ id: batch[0].id, rev: null, applied: false, error: error.message }];
    }
    // One bad row fails the whole call, so narrow it down and let the others through.
    const half = Math.ceil(batch.length / 2);
    return [
      ...(await push(batch.slice(0, half), userId)),
      ...(await push(batch.slice(half), userId)),
    ];
  }

  return {
    getUserId,
    close,
    push,

    async listChanges(cursor, limit) {
      let query = client
        .from('items')
        .select('id,rev,kind,size,updated_at')
        .order('updated_at')
        .order('id')
        .limit(limit);
      if (cursor) {
        const { updatedAt, id } = cursor;
        query = query.or(
          `updated_at.gt."${updatedAt}",and(updated_at.eq."${updatedAt}",id.gt.${id})`,
        );
      }
      const { data, error } = await query;
      if (error) throw error;
      const rows = data as (Change & { updated_at: string })[];
      const last = rows.at(-1);
      return {
        changes: rows.map(({ id, rev, kind, size }) => ({ id, rev, kind, size })),
        cursor: last ? { updatedAt: last.updated_at, id: last.id } : cursor,
      };
    },

    async fetch(ids) {
      const { data, error } = await client.from('items').select(COLUMNS).in('id', ids);
      if (error) throw error;
      return (data as WireItem[]).map(fromWire);
    },

    async upload(path, blob) {
      const { error } = await files().upload(path, blob, { upsert: false });
      if (error) throw toFileError(error);
    },

    async download(path) {
      const { data, error } = await files().download(path);
      if (!error) return data;
      if (isNotFound(error)) return null;
      throw toFileError(error);
    },

    async remove(paths) {
      const { error } = await files().remove(paths);
      if (error) throw error;
    },
  };
}
