// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const ALICE = '00000000-0000-4000-8000-00000000000a';
const BOB = '00000000-0000-4000-8000-00000000000b';
const ID = '10000000-0000-4000-8000-000000000001';

// The parts of Supabase the migration relies on, with its default grants.
const STUBS = `
  create role anon;
  create role authenticated;
  create schema auth;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  create schema storage;
  create table storage.buckets (id text primary key, name text not null, public boolean);
  create table storage.objects (
    id uuid primary key default gen_random_uuid(),
    bucket_id text references storage.buckets (id),
    name text
  );
  alter table storage.objects enable row level security;
  create function storage.foldername(name text) returns text[] language sql immutable
    as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
  grant usage on schema public, auth, storage to anon, authenticated;
  grant all on all tables in schema storage to anon, authenticated;
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant execute on functions to anon, authenticated;
  insert into auth.users values ('${ALICE}'), ('${BOB}');
`;

let pg: PGlite;
let migration: string;

beforeAll(async () => {
  migration = await readFile('supabase/migrations/0001_init.sql', 'utf8');
  pg = await PGlite.create();
  await pg.exec(STUBS);
  await pg.exec(migration);
}, 60_000);

afterAll(() => pg.close());

beforeEach(async () => {
  await pg.exec('reset role; truncate public.items; delete from storage.objects;');
});

async function as(role: 'authenticated' | 'anon', uid = '') {
  await pg.exec(`reset role; select set_config('test.uid', '${uid}', false); set role ${role};`);
}

const query = async <T>(sql: string, params: unknown[] = []) =>
  (await pg.query<T>(sql, params)).rows;

const item = (patch: object = {}) => ({
  id: ID,
  base_rev: null,
  parent_id: null,
  kind: 'note',
  name: 'a',
  mime: null,
  size: 1,
  content: 'x',
  pinned: false,
  created_at: 1,
  edited_at: 1,
  trashed_at: null,
  deleted_at: null,
  blob_path: null,
  ...patch,
});

const pushAs = (user: string | null, ...rows: object[]) =>
  query<{ id: string; rev: number | null; applied: boolean }>(
    'select * from public.push_items($1::jsonb, $2)',
    [JSON.stringify(rows), user],
  );

/** As the user that is signed in. */
const push = async (...rows: object[]) => {
  const [{ uid }] = await query<{ uid: string }>("select current_setting('test.uid', true) as uid");
  return pushAs(uid || null, ...rows);
};

const stored = async () => {
  await pg.exec('reset role');
  return query<{ name: string; user_id: string; rev: number; updated_at: Date }>(
    'select * from public.items order by id',
  );
};

describe('push_items', () => {
  beforeEach(() => as('authenticated', ALICE));

  it('inserts a new row at revision 1, owned by the caller', async () => {
    expect(await push(item())).toEqual([{ id: ID, rev: 1, applied: true }]);
    expect(await stored()).toMatchObject([{ name: 'a', user_id: ALICE, rev: 1, content: 'x' }]);
  });

  it('updates from the current revision, bumping rev and updated_at', async () => {
    await push(item());
    const [before] = await query<{ updated_at: Date }>('select updated_at from public.items');
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await push(item({ base_rev: 1, name: 'b' }))).toEqual([
      { id: ID, rev: 2, applied: true },
    ]);
    const [after] = await stored();
    expect(after).toMatchObject({ name: 'b', rev: 2 });
    expect(after.updated_at.getTime()).toBeGreaterThan(before.updated_at.getTime());
  });

  it('refuses a stale revision and changes nothing', async () => {
    await push(item());
    await push(item({ base_rev: 1, name: 'b' }));
    const before = await stored();
    await as('authenticated', ALICE);
    expect(await push(item({ base_rev: 1, name: 'stale' }))).toEqual([
      { id: ID, rev: null, applied: false },
    ]);
    expect(await stored()).toEqual(before);
  });

  it('refuses to insert an id that exists', async () => {
    await push(item());
    expect(await push(item({ name: 'again' }))).toEqual([{ id: ID, rev: null, applied: false }]);
    expect(await stored()).toMatchObject([{ name: 'a', rev: 1 }]);
  });

  it('returns one result per row, in order', async () => {
    await push(item());
    const other = '10000000-0000-4000-8000-000000000002';
    expect(await push(item({ base_rev: 7 }), item({ id: other }))).toEqual([
      { id: ID, rev: null, applied: false },
      { id: other, rev: 1, applied: true },
    ]);
  });

  it('refuses rows meant for another account', async () => {
    await expect(pushAs(BOB, item())).rejects.toThrow('Signed in as another user');
    await expect(pushAs(null, item())).rejects.toThrow('Signed in as another user');
    expect(await stored()).toEqual([]);
  });

  it('refuses an unknown kind', async () => {
    await expect(push(item({ kind: 'virus' }))).rejects.toThrow('items_kind_check');
  });
});

describe('row security', () => {
  it('ignores a spoofed owner or revision on insert', async () => {
    await as('authenticated', ALICE);
    await push(item({ user_id: BOB, rev: 9 }));
    await query(
      `insert into public.items (id, user_id, kind, name, created_at, edited_at, rev)
       values ('10000000-0000-4000-8000-000000000002', $1, 'note', 'direct', 1, 1, 9)`,
      [BOB],
    );
    expect(await stored()).toMatchObject([
      { user_id: ALICE, rev: 1 },
      { user_id: ALICE, rev: 1 },
    ]);
  });

  it('never changes the owner on update', async () => {
    await as('authenticated', ALICE);
    await push(item());
    await query('update public.items set user_id = $1, rev = 50', [BOB]);
    expect(await stored()).toMatchObject([{ user_id: ALICE, rev: 2 }]);
  });

  it('hides rows from other users and protects them', async () => {
    await as('authenticated', ALICE);
    await push(item());
    await as('authenticated', BOB);
    expect(await query('select * from public.items')).toEqual([]);
    expect((await pg.query("update public.items set name = 'hacked'")).affectedRows).toBe(0);
    expect(await push(item({ name: 'hacked' }))).toMatchObject([{ applied: false }]);
    expect(await push(item({ name: 'hacked', base_rev: 1 }))).toMatchObject([{ applied: false }]);
    await expect(query('delete from public.items')).rejects.toThrow('permission denied');
    expect(await stored()).toMatchObject([{ name: 'a', user_id: ALICE, rev: 1 }]);
  });

  it('gives anon errors, not empty lists, and a ping', async () => {
    await as('anon');
    await expect(query('select id from public.items limit 1')).rejects.toThrow('permission denied');
    await expect(push(item())).rejects.toThrow('permission denied');
    await expect(query("update public.items set name = 'x'")).rejects.toThrow('permission denied');
    expect(await query('select public.ping()')).toEqual([{ ping: 'ok' }]);
  });

  it('limits files to the user’s own folder of the private bucket', async () => {
    const add = (name: string, bucket = 'files') =>
      query('insert into storage.objects (bucket_id, name) values ($1, $2)', [bucket, name]);
    await as('authenticated', ALICE);
    await add(`${ALICE}/item/version`);
    await expect(add(`${BOB}/item/version`)).rejects.toThrow('row-level security');
    await expect(add('version')).rejects.toThrow('row-level security');

    await as('authenticated', BOB);
    expect(await query('select * from storage.objects')).toEqual([]);
    expect((await pg.query('delete from storage.objects')).affectedRows).toBe(0);
    expect((await pg.query("update storage.objects set name = 'x'")).affectedRows).toBe(0);
    await as('anon');
    expect(await query('select * from storage.objects')).toEqual([]);

    // Files are never overwritten, not even by their owner.
    await as('authenticated', ALICE);
    expect((await pg.query("update storage.objects set name = 'x'")).affectedRows).toBe(0);
    expect((await pg.query('delete from storage.objects')).affectedRows).toBe(1);
  });
});

it('can be run again without harm', async () => {
  await as('authenticated', ALICE);
  await push(item());
  await pg.exec('reset role');
  await pg.exec(migration);
  expect(await stored()).toHaveLength(1);
  expect(await query('select id, public from storage.buckets')).toEqual([
    { id: 'files', public: false },
  ]);
});
