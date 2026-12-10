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

The current app produces clips locally. The handoff manifest contains clip paths relative to its folder, hashes, sizes, and publication defaults. It does not transfer files to Drive or publish to YouTube yet.

## Target publishing flow

The local app will upload finished clips and the manifest to a user-selected Drive folder. A hosted control plane will keep durable publication state and queue uploads. A worker will retrieve clips from Drive and use the user's Google OAuth grant to upload videos directly to YouTube. YouTube's `publishAt` field will handle future release times for private videos.

Drive file IDs and checksums identify staged files; folder paths and filenames alone are not reliable identifiers. SQLite is suitable for the current single-user local app. The hosted service needs a durable database, encrypted per-user credentials, ownership checks, and a durable queue.

## Failure handling

Queue delivery can repeat, so local jobs use saved clip state and file locks to avoid duplicate encoding. Resumable YouTube uploads need persisted session state and reconciliation after timeouts: a lost response may mean Google accepted an upload. Retry logic must not create a duplicate video blindly. Validate that a scheduled publish time is still in the future immediately before upload; a past `publishAt` can make a video public immediately.

## Scope and hosting boundary

This is currently a single-operator local app. Native paths only exist on the computer running the local API and worker; a hosted function cannot read a user's computer folder by accepting a path string. Drive is the shared file handoff. Vercel can host API/control-plane requests, but large video transfer and long-running resumable uploads need an execution environment and storage strategy that support their size and duration.

The local server binds to loopback, uses a password session, and restricts access to `MEDIA_ROOT`. Before multi-user hosting, add account ownership, encrypted credentials, upload grants, quotas, audit history, and a durable worker runtime.
