# Snipcast implementation tasks

## Target

Keep FFmpeg on the user's computer. Users sign in with Supabase Auth, upload their finished clips to private Supabase Storage, and schedule from the hosted Snipcast site. Supabase Postgres stores ownership and job state. Users connect YouTube separately through Google OAuth. A publisher worker uploads clips to YouTube and stores the returned video IDs and status.

The local clipper must not receive a Supabase service-role key or another user's Google token. Use Supabase Auth identity and Storage policies to scope each user's data.

## Task 1 — Establish user identity and private clip access

**Do this first.** Build the identity and data-isolation foundation before uploading real clips.

- Configure Supabase Auth in the local Snipcast UI.
- Add versioned database migrations for user-owned batches and clips.
- Create one private `clips` bucket. Store objects under `<user_id>/<batch_id>/<clip_id>.mp4`.
- Add and review Row Level Security policies for user-owned rows and files.
- Keep privileged Supabase credentials server-side only.

**Checkpoint test:** create two test users. User A can sign in, create a batch, upload and read a small test clip. User B cannot list, read, overwrite, or delete A's clip or batch. The local clipper preserves its local-only flow if Supabase is unavailable.

**Progress:** UI and local API identity bridge, owner-scoped SQLite records, database/storage migration, and automated tests are implemented. Both the local ownership regression and the live two-user Supabase RLS/Storage test pass. See [`SUPABASE_SETUP.md`](SUPABASE_SETUP.md) for setup details.

## Task 2 — Upload completed local clips to Supabase

- Add a signed-in user's upload flow to the local app.
- Upload finished FFmpeg clips directly from the local computer to the private bucket; do not proxy video bytes through a Vercel Function.
- Use resumable uploads for larger clips and expose progress, retry, and cancel state.
- Store the object path, byte size, duration, and SHA-256 checksum with the batch/clip record.
- Mark a clip `staged` only after upload completion and server-side verification.

**Checkpoint test:** clip a short sample, upload it, verify size and checksum, and confirm the hosted account can see the clip after the local app closes.

**Progress:** the local batch screen can upload completed clips directly to private Storage with resumable progress, retry, and cancel behavior. A second migration restricts clip status writes and adds a database finalizer that verifies the stored object exists and records its byte size. Local SHA-256 is checked against the FFmpeg result before upload. The real Storage upload checkpoint remains to be run after applying migration `202612100002_verified_clip_uploads.sql`.

## Task 3 — Add the hosted Snipcast library and schedule UI

- Create the hosted web app using the same Supabase Auth project.
- List only the signed-in user's batches and clips.
- Add publication metadata and a schedule editor; store schedule times with an explicit timezone and UTC timestamp.
- Store each scheduled publication as a durable Postgres job with an auditable state.

**Checkpoint test:** the same account sees locally staged clips on the hosted site; a second account sees none of them. Create, edit, and cancel a schedule without uploading to YouTube yet.

**Progress:** an independent Vite app now lives in `hosted/`. It uses the existing Supabase Auth project, reads only RLS-visible batches/staged clips/publications, creates short-lived signed clip download links, and lets users create, edit, and cancel queued publication records. Migration `202612100003_scheduled_publications.sql` creates the owner-linked publication table and restricts browser writes to future queued jobs and cancellation. Migration `202612110001_restrict_clip_row_deletes.sql` removes direct client deletion of clip rows. Publishing is intentionally not wired yet. Apply migrations 003 and 004, configure the hosted app, then run the two-account isolation and schedule CRUD checkpoint in `docs/HOSTED_SETUP.md` before starting Task 4.

## Task 4 — Connect a user's YouTube channel

- Add a separate Google OAuth authorization flow for YouTube upload access.
- Allow each Snipcast user to connect multiple YouTube accounts/channels and manage each connection independently.
- Validate OAuth `state`, request offline access, and identify both the Google identity and authorized YouTube channel for every connection.
- Encrypt and persist each refresh token server-side, associated with the Supabase user ID and channel ID; never send refresh tokens to the browser.
- Add an owner-scoped YouTube connections table with a unique `(owner_id, channel_id)` constraint and a same-owner foreign key from each publication to its selected connection.
- Add a channel picker to the schedule editor and persist the selected connection on every publication. Existing jobs must not silently switch channels if an account is disconnected.
- Add connect, disconnect, reauthorization status, and per-channel scheduled-job counts in the hosted UI.

**Checkpoint test:** connect two test YouTube channels to one Snipcast user, select a different channel for each of two scheduled clips, refresh both tokens, and disconnect one channel. Verify the other channel remains usable, existing schedules retain their selected connection state, and a second Snipcast user cannot read or use either connection.

**Progress:** Vercel API handlers now implement authorization start/callback, one-time OAuth state validation, OpenID identity and YouTube channel discovery, multi-channel selection, server-side AES-256-GCM refresh-token encryption, owner-scoped connection listing, token refresh checks, and per-channel disconnect. Migration `202612110002_youtube_oauth_connections.sql` adds private connection/state tables and owner-matched publication channel references. The hosted schedule editor can pin a publication to a connected channel; disconnected schedules remain pinned. Apply the migration, configure Google and Vercel credentials in `docs/HOSTED_SETUP.md`, then run the two-channel Task 4 checkpoint before implementing Task 5 publishing.

## Task 5 — Build the durable YouTube publisher

- Add a durable queue/worker that claims due publication jobs and reads only the owner's staged clips and the exact YouTube connection selected for that publication.
- Upload with the YouTube resumable upload API. Store upload session state, progress, and returned video ID.
- For scheduled videos, upload as private with the intended future YouTube `publishAt` time; YouTube releases it at that time after processing.
- Reconcile uncertain upload responses before retrying so a timeout cannot silently create a duplicate video.
- Keep the worker separate from Vercel request handlers if a full video transfer can exceed function runtime limits.
- Claim a due job with one atomic conditional update that includes `status = 'queued'` and the worker's due-window predicate, then use the returned row. Do not select a queued row, let the user edit/cancel it, and later claim it using stale schedule data. Choose the upload lead window so the transfer can finish before YouTube's future `publishAt` time.

**Checkpoint test:** upload one private test clip, schedule one future release, interrupt and resume an upload, and verify the YouTube video ID and status are recorded.

## Task 6 — Reliability and release hardening

- Handle revoked tokens, failed uploads, missed times, duplicate queue delivery, quota errors, and deleted/moved files.
- Add per-user retention and deletion behavior for clips and publication records.
- Add logs/alerts that never expose OAuth tokens or signed upload URLs.
- Test timezone and daylight-saving transitions, worker restarts, and account isolation end to end.

**Checkpoint:** complete an end-to-end private test batch from local clipping through scheduled YouTube release before enabling public posting.

## Current progress

- Local FFmpeg clip creation and `handoff.json` export are implemented.
- Postiz integration has been removed.
- Supabase Auth is bridged into the local UI/API, and user-owned tables plus private Storage policies are in place. The live RLS test passed. Local-to-Supabase clip upload is implemented; its live upload/verification checkpoint is pending. Task 3's hosted app and migration are implemented; its live two-account/schedule CRUD checkpoint is pending. YouTube OAuth connection management and encrypted token persistence are implemented in `hosted/api/` and `hosted/server/`; Google Console setup and the live multi-user/two-channel checkpoint are pending. The YouTube publisher worker is not implemented.
- Task 1 and the Task 2 implementation are complete. The Task 2 live upload/verification checkpoint, Task 3's live two-account/schedule CRUD checkpoint, and Task 4's live OAuth checkpoint are pending. Task 5 publishing remains unimplemented.
