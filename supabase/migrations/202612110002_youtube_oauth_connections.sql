-- Private YouTube OAuth connections. Google refresh tokens are AES-256-GCM
-- encrypted by the Vercel API before they enter this table.

create table public.youtube_connections (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  google_subject text not null,
  google_email text not null,
  channel_id text not null,
  channel_title text not null,
  channel_thumbnail_url text,
  scopes text[] not null default '{}',
  refresh_token_encrypted text,
  status text not null default 'connected'
    check (status in ('connected', 'reauthorization_required', 'disconnected')),
  connected_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, channel_id),
  unique (id, owner_id),
  check (
    (status = 'disconnected' and refresh_token_encrypted is null)
    or (status <> 'disconnected' and refresh_token_encrypted is not null)
  )
);

create index youtube_connections_owner_idx
  on public.youtube_connections (owner_id, connected_at desc);

alter table public.youtube_connections enable row level security;
revoke all on public.youtube_connections from public, anon, authenticated;
grant select (id, owner_id, google_subject, google_email, channel_id, channel_title,
              channel_thumbnail_url, scopes, status, connected_at, updated_at)
  on public.youtube_connections to authenticated;
grant all on public.youtube_connections to service_role;

create policy "users read their own YouTube connection metadata"
  on public.youtube_connections for select to authenticated
  using ((select auth.uid()) = owner_id);

create table public.youtube_oauth_states (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  state_hash text not null unique check (state_hash ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

create index youtube_oauth_states_expiry_idx on public.youtube_oauth_states (expires_at);
alter table public.youtube_oauth_states enable row level security;
revoke all on public.youtube_oauth_states from public, anon, authenticated;
grant all on public.youtube_oauth_states to service_role;

create table public.youtube_oauth_pending (
  id uuid primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  google_subject text not null,
  google_email text not null,
  refresh_token_encrypted text not null,
  scopes text[] not null default '{}',
  channels jsonb not null check (jsonb_typeof(channels) = 'array' and jsonb_array_length(channels) > 0),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index youtube_oauth_pending_owner_idx on public.youtube_oauth_pending (owner_id, expires_at);
alter table public.youtube_oauth_pending enable row level security;
revoke all on public.youtube_oauth_pending from public, anon, authenticated;
grant all on public.youtube_oauth_pending to service_role;

alter table public.publications
  add column youtube_connection_id uuid;

alter table public.publications
  add constraint publications_youtube_connection_owner_fkey
  foreign key (youtube_connection_id, owner_id)
  references public.youtube_connections (id, owner_id)
  on delete no action deferrable initially deferred;

create index publications_youtube_connection_idx
  on public.publications (owner_id, youtube_connection_id, scheduled_at)
  where youtube_connection_id is not null;

-- Expose only this additional owner-checked destination field to the browser.
grant insert (youtube_connection_id) on public.publications to authenticated;
grant update (youtube_connection_id) on public.publications to authenticated;

drop policy "users schedule their own staged clips" on public.publications;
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
    and (
      youtube_connection_id is null
      or exists (
        select 1 from public.youtube_connections yc
        where yc.id = publications.youtube_connection_id
          and yc.owner_id = publications.owner_id
      )
    )
  );

drop policy "users edit or cancel queued publications" on public.publications;
create policy "users edit or cancel queued publications"
  on public.publications for update to authenticated
  using ((select auth.uid()) = owner_id and status = 'queued')
  with check (
    (select auth.uid()) = owner_id
    and status in ('queued', 'cancelled')
    and (status = 'cancelled' or scheduled_at > now())
    and (
      youtube_connection_id is null
      or exists (
        select 1 from public.youtube_connections yc
        where yc.id = publications.youtube_connection_id
          and yc.owner_id = publications.owner_id
      )
    )
  );

comment on column public.publications.youtube_connection_id is
  'Optional only for schedules created before YouTube connections are enabled. Once connected, the UI pins each schedule to an owner-matched channel and never silently reassigns it.';
