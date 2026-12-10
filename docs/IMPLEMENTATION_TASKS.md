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

## Task 4 — Connect a user's YouTube channel

- Add a separate Google OAuth authorization flow for YouTube upload access.
- Validate OAuth `state`, request offline access, and identify the authorized channel.
- Encrypt and persist the refresh token server-side, associated with the Supabase user ID.
- Add connect, disconnect, and reauthorization status in the hosted UI.

**Checkpoint test:** connect a test YouTube account, refresh its access token, disconnect it, and verify another Snipcast user cannot read or use that connection.

## Task 5 — Build the durable YouTube publisher

- Add a durable queue/worker that claims due publication jobs and reads only the owner's staged clips and YouTube connection.
- Upload with the YouTube resumable upload API. Store upload session state, progress, and returned video ID.
- For scheduled videos, upload as private with the intended future YouTube `publishAt` time; YouTube releases it at that time after processing.
- Reconcile uncertain upload responses before retrying so a timeout cannot silently create a duplicate video.
- Keep the worker separate from Vercel request handlers if a full video transfer can exceed function runtime limits.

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
- Supabase Auth is bridged into the local UI/API, and user-owned tables plus private Storage policies are in place. The live RLS test passed. Local-to-Supabase clip upload is implemented; its live upload/verification checkpoint is pending. Hosted scheduling, token persistence, and the production publisher flow are not wired yet.
- Task 1 and the Task 2 implementation are complete. The Task 2 live upload/verification checkpoint is pending; hosted scheduling and YouTube OAuth/publishing remain unimplemented.
