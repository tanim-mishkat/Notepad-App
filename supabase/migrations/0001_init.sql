-- Cloud copy of the app's local items. Safe to run again.

create table if not exists public.items (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  -- No foreign key: a parent may arrive later, or already be deleted.
  parent_id uuid,
  kind text not null check (kind in ('folder', 'note', 'doc', 'sheet', 'pdf', 'image', 'file')),
  name text not null,
  mime text,
  size bigint not null default 0,
  content text,
  pinned boolean not null default false,
  -- Device clocks, in milliseconds.
  created_at bigint not null,
  edited_at bigint not null,
  trashed_at bigint,
  deleted_at bigint,
  blob_path text,
  -- Set by the trigger below; clients cannot choose them.
  rev bigint not null default 0,
  updated_at timestamptz not null default now()
);

create index if not exists items_changes on public.items (user_id, updated_at, id);

create or replace function public.stamp_item()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.user_id := auth.uid();
    new.rev := 1;
  else
    new.user_id := old.user_id;
    new.rev := old.rev + 1;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

create or replace trigger stamp_item
before insert or update on public.items
for each row execute function public.stamp_item();

alter table public.items enable row level security;

drop policy if exists "Own items" on public.items;
create policy "Own items" on public.items
for all to authenticated
using (user_id = (select auth.uid()))
with check (user_id = (select auth.uid()));

-- Deleting is an update that sets deleted_at, so nobody needs `delete`.
revoke all on public.items from anon, authenticated;
-- Nothing for anon: a device whose session has ended must get an error, not an empty list.
grant select, insert, update on public.items to authenticated;

-- Writes each row only if the server still has the revision the device last saw.
-- `base_rev` null means the device believes the row is new. `expected_user` is the account the
-- device's data belongs to, in case another one has signed in since.
create or replace function public.push_items(rows jsonb, expected_user uuid)
returns table (id uuid, rev bigint, applied boolean)
language plpgsql
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  item record;
begin
  if expected_user is distinct from auth.uid() then
    raise exception 'Signed in as another user' using errcode = '42501';
  end if;

  for item in
    select *
    from jsonb_to_recordset(rows) as x (
      id uuid,
      base_rev bigint,
      parent_id uuid,
      kind text,
      name text,
      mime text,
      size bigint,
      content text,
      pinned boolean,
      created_at bigint,
      edited_at bigint,
      trashed_at bigint,
      deleted_at bigint,
      blob_path text
    )
  loop
    id := item.id;
    rev := null;

    if item.base_rev is null then
      insert into public.items as i (
        id, parent_id, kind, name, mime, size, content, pinned,
        created_at, edited_at, trashed_at, deleted_at, blob_path
      )
      values (
        item.id, item.parent_id, item.kind, item.name, item.mime, item.size, item.content,
        item.pinned, item.created_at, item.edited_at, item.trashed_at, item.deleted_at,
        item.blob_path
      )
      on conflict (id) do nothing
      returning i.rev into rev;
    else
      update public.items as i
      set
        parent_id = item.parent_id,
        kind = item.kind,
        name = item.name,
        mime = item.mime,
        size = item.size,
        content = item.content,
        pinned = item.pinned,
        created_at = item.created_at,
        edited_at = item.edited_at,
        trashed_at = item.trashed_at,
        deleted_at = item.deleted_at,
        blob_path = item.blob_path
      where i.id = item.id and i.rev = item.base_rev
      returning i.rev into rev;
    end if;

    applied := found;
    return next;
  end loop;
end;
$$;

revoke execute on function public.push_items(jsonb, uuid) from public, anon;
grant execute on function public.push_items(jsonb, uuid) to authenticated;

-- Called by the keep-alive workflow.
create or replace function public.ping()
returns text
language sql
stable
set search_path = ''
as $$ select 'ok' $$;

revoke execute on function public.ping() from public, authenticated;
grant execute on function public.ping() to anon;

-- File bytes, stored as <user id>/<item id>/<random id>. Files are never overwritten, so there is
-- deliberately no update policy.
insert into storage.buckets (id, name, public)
values ('files', 'files', false)
on conflict (id) do nothing;

drop policy if exists "Own files: select" on storage.objects;
create policy "Own files: select" on storage.objects
for select to authenticated
using (bucket_id = 'files' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "Own files: insert" on storage.objects;
create policy "Own files: insert" on storage.objects
for insert to authenticated
with check (bucket_id = 'files' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "Own files: delete" on storage.objects;
create policy "Own files: delete" on storage.objects
for delete to authenticated
using (bucket_id = 'files' and (storage.foldername(name))[1] = (select auth.uid())::text);
