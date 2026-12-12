-- Server-managed state for durable YouTube uploads.

alter table public.publications
  add column schedule_revision integer not null default 1 check (schedule_revision > 0),
  add column youtube_upload_session_encrypted text,
  add column upload_offset bigint not null default 0 check (upload_offset >= 0),
  add column upload_size_bytes bigint check (upload_size_bytes is null or upload_size_bytes > 0),
  add column upload_attempts integer not null default 0 check (upload_attempts >= 0),
  add column youtube_scheduled_at timestamptz,
  add column published_at timestamptz;

-- Publication session URLs are bearer credentials. Revoke table-wide client
-- reads and restore access only to non-secret publication metadata.
revoke select on public.publications from authenticated;
grant select (
  id, owner_id, clip_id, scheduled_at, timezone, title, description, tags,
  visibility, made_for_kids, status, youtube_video_id, last_error,
  youtube_connection_id, created_at, updated_at, schedule_revision,
  youtube_scheduled_at, published_at
) on public.publications to authenticated;

-- Schedule writes now go through the authenticated hosted API so it can
-- validate the 12-hour window and dispatch a durable Inngest event.
revoke insert, update on public.publications from authenticated;
-- Earlier migrations granted column-level write privileges. PostgreSQL keeps
-- those independent of a table-level revoke, so revoke them explicitly too.
revoke insert (
  owner_id, clip_id, scheduled_at, timezone, title, description, tags,
  visibility, made_for_kids, youtube_connection_id
) on public.publications from authenticated;
revoke update (
  scheduled_at, timezone, title, description, tags, visibility,
  made_for_kids, status, youtube_connection_id
) on public.publications from authenticated;

create or replace function public.claim_publication_for_upload(
  p_publication_id uuid,
  p_schedule_revision integer
)
returns setof public.publications
language sql
security definer
set search_path = ''
as $$
  update public.publications p
  set status = 'uploading',
      upload_attempts = p.upload_attempts + 1,
      last_error = null,
      updated_at = pg_catalog.now()
  where p.id = p_publication_id
    and p.schedule_revision = p_schedule_revision
    and p.status = 'queued'
    and p.scheduled_at > pg_catalog.now()
    and p.youtube_connection_id is not null
    and exists (
      select 1 from public.clips c
      where c.id = p.clip_id
        and c.owner_id = p.owner_id
        and c.status = 'staged'
        and c.object_path is not null
        and c.size_bytes > 0
    )
    and exists (
      select 1 from public.youtube_connections yc
      where yc.id = p.youtube_connection_id
        and yc.owner_id = p.owner_id
        and yc.status = 'connected'
        and yc.refresh_token_encrypted is not null
        and 'https://www.googleapis.com/auth/youtube.force-ssl' = any(yc.scopes)
    )
  returning p.*;
$$;

revoke all on function public.claim_publication_for_upload(uuid, integer)
  from public, anon, authenticated;
grant execute on function public.claim_publication_for_upload(uuid, integer)
  to service_role;

comment on column public.publications.youtube_upload_session_encrypted is
  'Encrypted YouTube resumable-upload session URL. Server-only bearer credential.';
