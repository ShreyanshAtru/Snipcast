-- Migration 002 originally removed broad INSERT/UPDATE privileges but left
-- authenticated users with direct clip-row DELETE. Batch deletion cascades to
-- clips, so direct table DELETE is not needed by the client.

revoke insert, update, delete on public.clips from public, anon, authenticated;
revoke update (status, size_bytes, sha256, updated_at)
  on public.clips from public, anon, authenticated;
grant insert (owner_id, batch_id, local_clip_id, part, object_path, duration_seconds)
  on public.clips to authenticated;
