̆̆-- Snipcast user-owned batch metadata and private clip storage.

create table public.batches (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  local_batch_id text not null,
  title text not null default '',
  description text not null default '',
  hashtags text not null default '',
  timezone text not null default 'UTC',
  schedule jsonb not null default '{}'::jsonb,
  status text not null default 'clipping'
    check (status in ('clipping', 'uploading', 'ready', 'scheduled', 'completed', 'failed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, local_batch_id),
  unique (id, owner_id)
);

create index batches_owner_created_idx on public.batches (owner_id, created_at desc);

create table public.clips (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  batch_id uuid not null,
  local_clip_id text not null,
  part integer not null check (part > 0),
  object_path text,
  size_bytes bigint check (size_bytes is null or size_bytes > 0),
  duration_seconds numeric(12, 3) check (duration_seconds is null or duration_seconds > 0),
  sha256 text check (sha256 is null or sha256 ~ '^[a-f0-9]{64}$'),
  status text not null default 'pending'
    check (status in ('pending', 'ready', 'uploading', 'staged', 'failed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (batch_id, owner_id)
    references public.batches (id, owner_id) on delete cascade,
  unique (batch_id, part),
  unique (owner_id, local_clip_id),
  unique (object_path),
  check (
    object_path is null
    or split_part(object_path, '/', 1) = owner_id::text
  )
);

create index clips_owner_batch_idx on public.clips (owner_id, batch_id);

alter table public.batches enable row level security;
alter table public.clips enable row level security;

revoke all on public.batches, public.clips from anon, public;
grant select, insert, update, delete on public.batches to authenticated;
grant select, insert, update, delete on public.clips to authenticated;

create policy "users manage their own batches"
  on public.batches for all to authenticated
  using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);

create policy "users manage their own clips"
  on public.clips for all to authenticated
  using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);

insert into storage.buckets (id, name, public, allowed_mime_types)
values ('clips', 'clips', false, array['video/mp4'])
on conflict (id) do update set
  public = false,
  allowed_mime_types = array['video/mp4'];

create policy "users upload clips to their own folder"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'clips'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

create policy "users read clips in their own folder"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'clips'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

create policy "users update clips in their own folder"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'clips'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  )
  with check (
    bucket_id = 'clips'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

create policy "users delete clips in their own folder"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'clips'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );
