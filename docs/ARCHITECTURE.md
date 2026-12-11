# Snipcast architecture

## Current local clipping app

The browser talks to a local FastAPI server. The API validates the source and output paths, probes media with ffprobe, and saves the batch in SQLite. A Celery worker receives jobs through Redis, invokes FFmpeg, validates the resulting MP4s, and writes checksums plus a versioned `handoff.json` manifest to the output folder. A dispatcher requeues saved jobs if Redis was unavailable when they were created.

```mermaid
flowchart TD
  UI[Local React UI] --> API[FastAPI]
  API --> DB[(SQLite jobs and clips)]
  API --> Queue[Redis queue]
  Dispatch[Celery dispatcher] --> DB
  Dispatch --> Queue
  Queue --> Worker[Celery worker]
  Worker --> DB
  Worker --> FFmpeg[FFmpeg subprocess]
  FFmpeg --> Files[Local MP4 clips]
  Worker --> Manifest[handoff.json]
```

The local app produces clips and uploads staged MP4s directly from the browser to the user's private Supabase Storage bucket. The handoff manifest contains local clip paths, hashes, sizes, and publication defaults. The hosted app in `hosted/` lists staged clips and stores schedule rows in Supabase; it does not publish to YouTube yet.

## Target publishing flow

The hosted control plane and publication table use the same Supabase Auth identities as the local clipper. RLS scopes batches, clips, schedules, and private files to the signed-in user. Each Snipcast user can connect multiple YouTube channels through Google OAuth and choose a target channel for each publication. A separate durable worker streams staged clips from Supabase Storage to the selected channel. YouTube's `publishAt` field will handle future release times for private videos.

Supabase object paths, clip IDs, and checksums identify staged files; paths and filenames alone are not sufficient publication state. SQLite remains the local clipper's job database. Supabase Postgres holds hosted schedules, channel-to-user ownership, and publication state. Each publication must reference an owner-matched YouTube connection. Refresh tokens must be encrypted and remain server-side; the hosted browser uses only a publishable key.

## Failure handling

Queue delivery can repeat, so local jobs use saved clip state and file locks to avoid duplicate encoding. Resumable YouTube uploads need persisted session state and reconciliation after timeouts: a lost response may mean Google accepted an upload. Retry logic must not create a duplicate video blindly. Validate that a scheduled publish time is still in the future immediately before upload; a past `publishAt` can make a video public immediately.

## Scope and hosting boundary

Native paths only exist on the computer running the local API and worker; a hosted function cannot read a user's computer folder by accepting a path string. Supabase Storage is the shared handoff. Vercel can host the static hosted app and control-plane requests; the YouTube transfer should run in a separate worker with durable job claims and resumable upload state.

The local server binds to loopback, uses a password session, and restricts access to `MEDIA_ROOT`. Before multi-user hosting, add account ownership, encrypted credentials, upload grants, quotas, audit history, and a durable worker runtime.
