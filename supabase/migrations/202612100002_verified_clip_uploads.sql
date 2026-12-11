-- Let authenticated users create clip rows, but only the database may mark
-- them staged after checking the corresponding private Storage object.

revoke insert, update, delete on public.clips from public, anon, authenticated;
revoke update (status, size_bytes, sha256, updated_at)
  on public.clips from public, anon, authenticated;
grant insert (owner_id, batch_id, local_clip_id, part, object_path, duration_seconds)
  on public.clips to authenticated;

create or replace function public.finalize_clip_upload(
  p_clip_id uuid,
  p_sha256 text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  clip_row public.clips;
  stored_size bigint;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  if p_sha256 is null or p_sha256 !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid clip checksum';
  end if;

  select * into clip_row
  from public.clips c
  where c.id = p_clip_id and c.owner_id = (select auth.uid())
  for update;

  if not found then
    raise exception 'Clip not found';
  end if;

  if clip_row.object_path is null
     or split_part(clip_row.object_path, '/', 1) <> (select auth.uid()::text) then
    raise exception 'Clip storage path is invalid';
  end if;

  select nullif(o.metadata ->> 'size', '')::bigint into stored_size
  from storage.objects o
  where o.bucket_id = 'clips' and o.name = clip_row.object_path;

  if not found or stored_size is null or stored_size <= 0 then
    raise exception 'Uploaded clip is missing from private Storage';
  end if;

  update public.clips
  set size_bytes = stored_size,
      sha256 = p_sha256,
      status = 'staged',
      updated_at = pg_catalog.now()
  where id = p_clip_id;
end;
$$;

revoke all on function public.finalize_clip_upload(uuid, text) from public, anon;
grant execute on function public.finalize_clip_upload(uuid, text) to authenticated;
