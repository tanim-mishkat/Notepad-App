import type { RemoteItem } from '../db';
import type { PushResult, Remote } from './remote';
import { fromWire, toWire, type PushItem } from './wire';

/** In-memory server for tests, with the same checks as `push_items`. */
export function createFakeRemote(userId = 'user-1') {
  const rows = new Map<string, RemoteItem>();
  const changedAt = new Map<string, string>();
  const files = new Map<string, Blob>();
  const session: { userId: string | undefined } = { userId };
  let clock = Date.parse('2026-01-01');

  function write(item: Omit<RemoteItem, 'rev'>): number {
    const rev = (rows.get(item.id)?.rev ?? 0) + 1;
    rows.set(item.id, { ...item, rev });
    changedAt.set(item.id, new Date(++clock).toISOString());
    return rev;
  }

  function pushOne(item: PushItem): PushResult {
    const { id, baseRev } = item;
    const current = rows.get(id)?.rev ?? null;
    if (current !== baseRev) return { id, rev: null, applied: false };
    // Through the wire format, as on the way to the real server.
    const stored = fromWire({ ...toWire(item), rev: 0 });
    return { id, rev: write(stored), applied: true };
  }

  const remote: Remote = {
    getUserId: async () => session.userId,
    async listChanges(cursor, limit) {
      const after = cursor ? `${cursor.updatedAt} ${cursor.id}` : '';
      const page = [...changedAt]
        .map(([id, updatedAt]) => ({ id, updatedAt, key: `${updatedAt} ${id}` }))
        .filter(({ key }) => key > after)
        .sort((a, b) => (a.key < b.key ? -1 : 1))
        .slice(0, limit);
      const last = page.at(-1);
      return {
        changes: page.map(({ id }) => {
          const { rev, kind, size } = rows.get(id)!;
          return { id, rev, kind, size };
        }),
        cursor: last ? { updatedAt: last.updatedAt, id: last.id } : cursor,
      };
    },
    fetch: async (ids) => ids.flatMap((id) => rows.get(id) ?? []),
    async push(items, expectedUser) {
      if (expectedUser !== session.userId) throw new Error('Signed in as another user');
      return items.map(pushOne);
    },
    async upload(path, blob) {
      if (files.has(path)) throw new Error('Path is taken');
      files.set(path, blob);
    },
    download: async (path) => files.get(path) ?? null,
    async remove(paths) {
      for (const path of paths) files.delete(path);
    },
    close: () => undefined,
  };

  return {
    remote,
    rows,
    files,
    /** Who the server takes requests to be from. */
    session,
    /** Another device adds an item. */
    add(item: Partial<RemoteItem> & { id: string }) {
      write({
        parentId: null,
        kind: 'note',
        name: 'remote',
        mime: null,
        size: item.content?.length ?? 0,
        content: item.kind && item.kind !== 'note' ? null : '',
        pinned: false,
        createdAt: 1,
        editedAt: 1,
        trashedAt: null,
        deletedAt: null,
        blobPath: null,
        ...item,
      });
    },
    /** Another device, up to date with the server, edits an item. */
    edit(id: string, patch: Partial<RemoteItem>) {
      write({ ...rows.get(id)!, ...patch });
    },
    /** Moves the server's clock on (or back). */
    wait(ms: number) {
      clock += ms;
    },
    /** The server loses everything. */
    reset() {
      for (const map of [rows, changedAt, files]) map.clear();
    },
  };
}
