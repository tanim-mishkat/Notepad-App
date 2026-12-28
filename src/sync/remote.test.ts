// @vitest-environment node
import { createClient } from '@supabase/supabase-js';
import { expect, it, vi } from 'vitest';
import { createRemote, FileError } from './remote';
import type { PushItem } from './wire';

const setup = (respond: (url: URL, body: string) => Response) => {
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    respond(new URL(String(input)), String(init?.body ?? '')),
  );
  const auth = { persistSession: false, autoRefreshToken: false };
  const client = createClient('https://test.supabase.co', 'key', { global: { fetch }, auth });
  const connection = { client, getUserId: async () => 'u', close: () => undefined };
  return { remote: createRemote(connection), fetch };
};

const item = (id: string, content = ''): PushItem => ({
  id,
  parentId: null,
  kind: 'note',
  name: id,
  mime: null,
  size: 0,
  content,
  pinned: false,
  createdAt: 1,
  editedAt: 2,
  trashedAt: null,
  deletedAt: null,
  blobPath: null,
  baseRev: 3,
});

it('lists the changes after the cursor, without their content', async () => {
  const updatedAt = '2026-12-28T10:00:00.123456+00:00';
  let url!: URL;
  const { remote } = setup((requested) => {
    url = requested;
    return Response.json([{ id: 'b', rev: 2, kind: 'note', size: 3, updated_at: 'later' }]);
  });
  const page = await remote.listChanges({ updatedAt, id: 'a' }, 50);
  expect(url.pathname).toBe('/rest/v1/items');
  expect(url.searchParams.get('select')).toBe('id,rev,kind,size,updated_at');
  expect(url.searchParams.get('order')).toBe('updated_at.asc,id.asc');
  expect(url.searchParams.get('limit')).toBe('50');
  expect(url.searchParams.get('or')).toBe(
    `(updated_at.gt."${updatedAt}",and(updated_at.eq."${updatedAt}",id.gt.a))`,
  );
  expect(page).toEqual({
    cursor: { updatedAt: 'later', id: 'b' },
    changes: [{ id: 'b', rev: 2, kind: 'note', size: 3 }],
  });
});

it('fetches full rows and maps them', async () => {
  const { remote } = setup((url) => {
    expect(url.searchParams.get('id')).toBe('in.(a,b)');
    return Response.json([{ id: 'b', parent_id: 'a', edited_at: 5, blob_path: 'p', rev: 2 }]);
  });
  const [row] = await remote.fetch(['a', 'b']);
  expect(row).toMatchObject({ id: 'b', parentId: 'a', editedAt: 5, blobPath: 'p', rev: 2 });
});

it('sends clean text, the expected revision and the expected user', async () => {
  let body: unknown;
  const { remote } = setup((_, sent) => {
    body = JSON.parse(sent);
    return Response.json([]);
  });
  await remote.push([{ ...item('a', 'x\0\ud83d'), name: 'n\0' }], 'user-1');
  expect(body).toMatchObject({
    expected_user: 'user-1',
    rows: [{ id: 'a', name: 'n', content: 'x\ufffd', base_rev: 3 }],
  });
});

it('narrows a refused batch down to the bad row', async () => {
  const { remote } = setup((_, body) => {
    const { rows } = JSON.parse(body) as { rows: { id: string; content: string }[] };
    return rows.some((row) => row.content === 'bad')
      ? Response.json({ code: '22P05', message: 'unsupported' }, { status: 400 })
      : Response.json(rows.map(({ id }) => ({ id, rev: 4, applied: true })));
  });
  const results = await remote.push([item('a'), item('b'), item('c', 'bad'), item('d')], 'u');
  expect(results).toEqual([
    { id: 'a', rev: 4, applied: true },
    { id: 'b', rev: 4, applied: true },
    { id: 'c', rev: null, applied: false, error: 'unsupported' },
    { id: 'd', rev: 4, applied: true },
  ]);
});

it('fails as a whole when not authorised or unreachable', async () => {
  const denied = setup(() => Response.json({ code: 'PGRST301', message: 'jwt' }, { status: 401 }));
  await expect(denied.remote.push([item('a'), item('b')], 'u')).rejects.toThrow('jwt');
  expect(denied.fetch).toHaveBeenCalledTimes(1);

  const down = setup(() => {
    throw new TypeError('Failed to fetch');
  });
  await expect(down.remote.push([item('a')], 'u')).rejects.toThrow('Failed to fetch');
  await expect(down.remote.upload('p', new Blob(['x']))).rejects.not.toBeInstanceOf(FileError);
});

it('does not blame a file for an expired token', async () => {
  const { remote } = setup(() =>
    Response.json(
      { statusCode: '403', message: '"exp" claim timestamp check failed' },
      { status: 400 },
    ),
  );
  await expect(remote.upload('p', new Blob(['x']))).rejects.not.toBeInstanceOf(FileError);
});

it('tells a missing file from a failed download', async () => {
  const missing = { statusCode: '404', error: 'not_found', message: 'Object not found' };
  const { remote } = setup((url) =>
    url.pathname.endsWith('/gone')
      ? Response.json(missing, { status: 400 })
      : Response.json({ statusCode: '413', message: 'Too large' }, { status: 413 }),
  );
  expect(await remote.download('gone')).toBeNull();
  await expect(remote.download('other')).rejects.toBeInstanceOf(FileError);
});
