-- The hosted publishing API and worker use the service-role client to verify
-- staged clips and create signed Storage URLs. RLS bypass does not replace
-- PostgreSQL table privileges, so grant only the clip columns they read.
grant select (id, owner_id, object_path, size_bytes, sha256, status)
  on public.clips to service_role;
