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

The local app produces clips and uploads finished MP4s directly from the browser to the user's private Supabase Storage bucket. The handoff manifest contains local clip paths, hashes, sizes, and publication defaults. Video bytes do not pass through the local API or a Vercel Function.

## Hosted library and publishing

The separate Vite app in `hosted/` reads the signed-in user's staged clips and publications. Vercel API handlers manage publication records and Google OAuth connections. Refresh tokens are encrypted on the server and are not sent to the browser. Each publication is pinned to an owner-matched YouTube connection.

Supabase Postgres is the durable source for cloud clip metadata, OAuth connection ownership, publication state, and schedules. Inngest dispatches publisher work; the worker reads the staged object and channel selected by the owner. SQLite remains local job state and is not the hosted schedule database.

```mermaid
flowchart LR
  Local[Local clipper] -->|upload| Storage[(Private Supabase Storage)]
  Local -->|owner-scoped metadata| DB[(Supabase Postgres)]
  Browser[Hosted React app] --> API[Vercel API]
  API --> DB
  API -->|dispatch| Inngest[Inngest]
  Inngest --> Worker[Publication worker]
  Worker -->|read staged clip| Storage
  Worker -->|resumable upload and release time| YouTube[YouTube Data API]
  Worker --> DB
```

## Failure handling

Queue delivery can repeat, so local jobs use saved clip state and file locks to avoid duplicate encoding. Resumable YouTube uploads need persisted session state and reconciliation after timeouts: a lost response may mean Google accepted an upload. Retry logic must not create a duplicate video blindly. Validate that a scheduled publish time is still in the future immediately before upload; a past `publishAt` can make a video public immediately.

## Scope and hosting boundary

Native paths exist only on the computer running the local app. Hosted code uses verified Supabase Storage object paths rather than accepting a local path. The Inngest worker handles YouTube transfer with durable publication state and resumable upload support.

The local server binds to loopback, uses a password session, and restricts access to `MEDIA_ROOT`. The hosted browser uses only the Supabase publishable key; service-role credentials, Google client secrets, refresh tokens, and token-encryption keys remain server-side.

See `docs/VALIDATION.md` for implementation and live-integration checkpoint status, and `docs/HOSTED_SETUP.md` for deployment configuration.
