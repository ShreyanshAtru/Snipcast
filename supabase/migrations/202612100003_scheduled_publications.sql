-- User-owned publication queue. The publisher service will later transition
-- rows beyond queued/cancelled with its server-only credentials.

create unique index if not exists clips_id_owner_unique
  on public.clips (id, owner_id);

create table public.publications (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  clip_id uuid not null,
  scheduled_at timestamptz not null,
  timezone text not null check (length(trim(timezone)) > 0),
  title text not null check (length(trim(title)) between 1 and 100),
  description text not null default '',
  tags text[] not null default '{}',
  visibility text not null default 'private'
    check (visibility in ('private', 'unlisted', 'public')),
  made_for_kids boolean not null default false,
  status text not null default 'queued'
    check (status in ('queued', 'uploading', 'scheduled', 'publishing', 'published', 'failed', 'cancelled')),
  youtube_video_id text,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint publications_clip_owner_fkey
    foreign key (clip_id, owner_id)
    references public.clips (id, owner_id) on delete cascade
);

create index publications_owner_schedule_idx
  on public.publications (owner_id, scheduled_at asc);

create unique index publications_one_active_per_clip_idx
  on public.publications (clip_id)
  where status in ('queued', 'uploading', 'scheduled', 'publishing');

alter table public.publications enable row level security;
revoke all on public.publications from public, anon;
revoke all on public.publications from authenticated;
grant select on public.publications to authenticated;
grant insert (owner_id, clip_id, scheduled_at, timezone, title, description, tags, visibility, made_for_kids)
  on public.publications to authenticated;
grant update (scheduled_at, timezone, title, description, tags, visibility, made_for_kids, status)
  on public.publications to authenticated;
grant all on public.publications to service_role;

create policy "users read their own publications"
  on public.publications for select to authenticated
  using ((select auth.uid()) = owner_id);

create policy "users schedule their own staged clips"
  on public.publications for insert to authenticated
  with check (
    (select auth.uid()) = owner_id
    and status = 'queued'
    and scheduled_at > now()
    and exists (
      select 1 from public.clips c
      where c.id = publications.clip_id
        and c.owner_id = publications.owner_id
        and c.status = 'staged'
        and c.object_path is not null
    )
  );

create policy "users edit or cancel queued publications"
  on public.publications for update to authenticated
  using ((select auth.uid()) = owner_id and status = 'queued')
  with check (
    (select auth.uid()) = owner_id
    and status in ('queued', 'cancelled')
    and (status = 'cancelled' or scheduled_at > now())
  );

comment on policy "users edit or cancel queued publications" on public.publications is
  'Client edits/cancellation are restricted to queued rows. A publisher must atomically claim rows using status=queued plus its due-window predicate and consume the returned row; row locking serializes that claim against user edits/cancellation. Cancelled rows cannot be re-queued by authenticated users.';

create or replace function public.touch_publication_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = pg_catalog.now();
  return new;
end;
$$;

create trigger publications_touch_updated_at
  before update on public.publications
  for each row execute function public.touch_publication_updated_at();
