# Snipcast: Drive-to-YouTube publishing system design

**Status:** Superseded by the Supabase Storage implementation. Retained as historical design context.
**Current design:** See [`ARCHITECTURE.md`](ARCHITECTURE.md), [`HOSTED_SETUP.md`](HOSTED_SETUP.md), and [`IMPLEMENTATION_TASKS.md`](IMPLEMENTATION_TASKS.md). The shipped handoff uses private Supabase Storage rather than Google Drive.

## 1. Summary

The local Snipcast app creates clips and uploads them to a user-selected Google Drive folder. A hosted Snipcast service stores the publication plan, reads the clips from Drive, and uploads them to the selected YouTube channel. YouTube handles the scheduled release time after the video is uploaded as private.

Drive is the shared handoff, not the job database. Store Drive file IDs, checksums, schedules, upload state, and YouTube video IDs in a durable database. A file name or folder path alone is not a reliable identifier.

Vercel hosts the UI, OAuth callbacks, and API. For the first reliable version, a durable worker should perform Drive-to-YouTube transfers. Vercel Functions can coordinate work; they should not be assumed to provide a persistent filesystem or unlimited upload runtime. A later implementation can evaluate Vercel Workflows/Queues for orchestration, with each upload operation designed to resume from persisted state.

## 2. Goals and non-goals

### Goals

- Keep source video access and FFmpeg encoding on the local computer.
- Publish directly to YouTube through the YouTube Data API.
- Let users choose or create a Drive folder for completed clips.
- Publish to a YouTube channel authorized by the user.
- Schedule uploads for a future time and show per-clip status.
- Resume interrupted Drive transfers and YouTube resumable uploads without silently creating duplicate videos.
- Keep the existing local clip-only workflow usable if cloud publishing is unavailable.

### Non-goals for the first release

- Multi-platform posting.
- Video editing or transcoding in Vercel.
- Arbitrary remote execution against a user's computer or filesystem.
- Team roles, billing, analytics, or enterprise shared-drive administration.
- Exactly-once behavior across Google APIs. The design minimizes duplicates and makes ambiguous outcomes visible, but distributed API calls cannot be made atomic with the database.

## 3. Proposed architecture

```mermaid
flowchart LR
  subgraph Local[User's computer]
    UI[Snipcast local UI/API]
    FF[FFmpeg clipper]
    Agent[Drive handoff client]
    UI --> FF --> Agent
  end

  subgraph Cloud[Hosted Snipcast]
    Web[Vercel UI and API]
    OAuth[Google OAuth callbacks]
    DB[(Postgres job and publication state)]
    Queue[Durable queue or workflow]
    Worker[Publisher worker]
    Web --> DB
    OAuth --> DB
    Web --> Queue --> Worker
    Worker --> DB
  end

  Drive[(Google Drive)]
  YouTube[(YouTube Data API)]
  Agent -->|upload clips and manifest| Drive
  Worker -->|list/download selected files| Drive
  Worker -->|resumable upload and publishAt| YouTube
  Web --> OAuth
```

### Component responsibilities

| Component | Responsibility |
| --- | --- |
| Local Snipcast | Validate local paths, run FFmpeg, create checksums and a handoff manifest, transfer finished clips to Drive, show transfer progress. |
| Google Picker / Drive API | Let the user select a Drive folder or let Snipcast create a dedicated folder; return stable file/folder IDs. |
| Vercel API | User sessions, OAuth callbacks, selected folder/channel settings, batch creation, status and cancellation requests. |
| Postgres | Authoritative jobs, clip metadata, OAuth token references, reservations, state transitions, retry data and audit events. |
| Queue/workflow | Durable dispatch and retry of publication work. It must not be the only place where job state exists. |
| Publisher worker | Download Drive media as a stream, upload to YouTube resumably, record returned YouTube IDs, reconcile processing and publication status. |
| Drive | Temporary or retained storage of finished clips and the handoff manifest. It does not own scheduling state. |
| YouTube | Destination for uploaded videos and the service that releases private scheduled videos at `publishAt`. |

## 4. End-to-end workflow

### A. Connect Google and choose destinations

1. The user signs in to Snipcast.
2. The user connects Google and grants the Drive and YouTube access required by enabled features.
3. Snipcast validates Drive access and lists the user's authorized YouTube channels using the YouTube API.
4. The user selects a YouTube channel and either selects a Drive folder with Google Picker or asks Snipcast to create a dedicated `Snipcast` folder.
5. The backend saves the selected folder ID, YouTube channel ID, and encrypted refresh-token reference.

Prefer the narrow Drive `drive.file` scope with Picker and app-created folders. It limits the app to files the user selects or the app creates. Scanning arbitrary existing Drive folders may require broader Drive access and a more involved consent/verification path. Do not request broad Drive access unless the product really needs it.

### B. Clip locally and stage files

1. The user plans and starts a batch in the local app.
2. FFmpeg writes clips to a new, batch-owned output directory.
3. For every clip, the local app computes SHA-256, file size, duration, and media type. It writes a manifest with stable batch/clip IDs and publication metadata.
4. For each clip, the local app asks Snipcast's API to initiate a Drive resumable upload. The API checks the user's folder access and creates the Drive file metadata with the selected folder as its parent, then returns the temporary Drive upload-session URI.
5. The local app streams clip bytes directly to Google Drive using that session URI. Video bytes never pass through a Vercel Function. Treat the session URI as a secret: it authorizes that upload, so do not log it or expose it to unrelated clients.
6. After each upload completes, the local app returns the Drive file ID to Snipcast. The backend verifies the file's parent, size, and metadata using the user's Drive authorization. It reports `staged` only after verification.
7. Once all expected clips are staged, the local app submits the manifest (or batch ID and clip metadata) to Snipcast's API. The API validates ownership, channel, folder, schedule, clip count, checksums, and future timestamps before queuing publications.

The local database can remain authoritative for the local clipping session, but hosted publication state must live in Postgres. The JSON manifest is a portable handoff and recovery artifact; it is not the hosted system's sole database.

### C. Publish and schedule

1. The publisher claims one eligible publication using a database lease/lock and an idempotency key.
2. It refreshes the user's Google access token when needed.
3. It downloads the Drive file by file ID, streaming it through bounded memory or a temporary file. It verifies expected size/checksum before uploading.
4. It starts or resumes a YouTube resumable upload using video metadata and a private visibility setting. Persist the resumable session URI securely and associate it with the publication.
5. The upload request includes `status.privacyStatus = private` and the planned UTC `status.publishAt` time. The schedule must still be in the future at submission time.
6. After YouTube returns a video ID, the publisher stores it immediately and marks the publication `uploaded`/`processing`/`scheduled` according to API status. The UI displays the YouTube ID and link when available.
7. A periodic reconciliation job checks YouTube processing and publication state. It records success or a user-actionable failure; it does not re-upload a video just because status polling failed.
8. Drive files are deleted only according to an explicit retention setting, after successful upload and the configured recovery window. Default initial behavior: keep staged clips.

YouTube's `publishAt` is for a private video that has never been published. A past timestamp can publish immediately, so validate again immediately before submission. A successful upload response does not mean processing is complete or that a scheduled video has already gone public.

## 5. Handoff manifest

Use JSON with a versioned schema. Example:

```json
{
  "schema_version": 1,
  "batch_id": "stable-uuid",
  "created_at": "2026-12-03T10:00:00Z",
  "drive_folder_id": "google-drive-folder-id",
  "youtube_channel_id": "youtube-channel-id",
  "clips": [
    {
      "clip_id": "stable-uuid",
      "drive_file_id": "google-drive-file-id",
      "filename": "clip_0001.mp4",
      "sha256": "hex-digest",
      "size_bytes": 12345678,
      "mime_type": "video/mp4",
      "title": "Clip title",
      "description": "Description and hashtags",
      "scheduled_at": "2026-12-10T14:30:00Z",
      "privacy_status": "private",
      "made_for_kids": false
    }
  ]
}
```

Treat the manifest as untrusted input. Resolve Drive files using stored IDs and authenticated API calls; do not follow arbitrary URLs from the manifest. Validate all fields, enforce batch limits, and reject duplicate IDs or conflicting schedules.

## 6. Data and state model

Minimum records:

- **GoogleConnection:** user ID, encrypted refresh token, granted scopes, token status, channel IDs, last successful refresh.
- **Batch:** owner, local batch ID, Drive folder ID, YouTube channel ID, state, timezone, created/updated timestamps.
- **Clip:** clip ID, batch ID, Drive file ID, name, MIME type, size, SHA-256, duration, metadata, local cleanup preference.
- **Publication:** clip ID, destination channel ID, scheduled UTC time, state, YouTube video ID, resumable-session reference, retry count, last error.
- **Event:** actor, timestamp, state transition, safe diagnostic details.

Suggested publication states:

`planned → staged → queued → uploading → uploaded → processing → scheduled → published`

Other terminal or attention states: `failed`, `unknown`, `cancelled`, `needs_reauthorization`.

The `unknown` state is important: if the upload request may have reached YouTube but the response was lost, do not automatically start a fresh `videos.insert`. First reconcile the existing resumable session or require manual review. Make state transitions explicit and append an audit event for every attempt.

## 7. Authentication and Google Cloud setup

The operator will need a Google Cloud project and to enable only the **Google Drive API** and **YouTube Data API v3** for this design; there is no need to enable every Google API. API enablement and OAuth scopes are separate: enabling an API makes it callable, while scopes define what the user allows Snipcast to do. The OAuth consent screen, authorized domains, redirect URL, test users, and client credentials must match the deployed Snipcast domain. Keep client secrets and refresh tokens out of the frontend, local manifest, and logs.

For early testing, use a test OAuth configuration and an allow-listed account. An External app left in Testing generally issues refresh tokens that expire after seven days when it requests Drive or YouTube scopes; expect to reconnect during development. Do not treat a test refresh token as a production credential. Before onboarding other users, confirm the current Google verification requirements for the exact scopes and audience. YouTube uploads require user OAuth, not an API key. Drive's broad read scopes are restricted; `drive.file` plus Picker is preferred where it fits the flow. See [Google OAuth testing behavior](https://developers.google.com/identity/protocols/oauth2#expiration) and [OAuth app verification states](https://developers.google.com/identity/protocols/oauth2/production-readiness/overview).

Recommended auth handling:

- Keep OAuth authorization-code exchange and refresh on the server.
- Keep Drive refresh tokens on the server; let the local app transfer clip bytes with a per-file resumable upload URI rather than a reusable Google refresh token.
- Use `state` and PKCE where applicable; validate exact redirect URIs.
- Encrypt refresh tokens at rest using a managed key or equivalent secret envelope.
- Store granted scopes and handle missing/revoked scopes as reconnect-required.
- Request incremental scopes only when the user enables Drive or YouTube publishing.
- Offer disconnect/revoke and account-reconnect UI.
- Never log access tokens, refresh tokens, resumable upload session URLs, or raw signed links.

## 8. Reliability, security, and product caveats

### Duplicate and ambiguous uploads

Google Drive upload, database writes, and YouTube upload are separate transactions. Use stable IDs, per-publication idempotency keys, a single active lease, checksums, and persisted resumable-session state. A worker timeout after YouTube accepted a video is not safe to retry as a new insert. Expose `unknown` and reconcile rather than duplicating.

### Scheduling and channel correctness

- Save the intended YouTube channel ID and revalidate it before upload.
- Convert local schedule/timezone input to UTC once and retain the original timezone for display.
- Reject past times, near-immediate times if upload/processing lead time is insufficient, and invalid daylight-saving times.
- If upload is delayed past its scheduled time, stop for user decision; do not accidentally publish immediately.
- One YouTube Google identity can have multiple channel/Brand Account contexts; make channel selection explicit.

### Drive-specific

- The user can move, rename, delete, or revoke access to a staged file. Store file IDs and show a clear missing/revoked-file error.
- Drive resumable upload session URIs expire after one week. If a local upload is interrupted beyond that window, start a new session only after checking whether the file was already completed.
- A folder ID is safer than a text path; Drive names are not globally unique and a file may have more than one parent context.
- Check available user storage and upload errors; avoid repeatedly uploading the same clip after a local restart by comparing batch/clip IDs and checksums.
- Respect Drive API quotas, user storage limits, shared-drive membership, and download restrictions. Handle pagination when listing folder contents.
- Avoid making clips public to simplify access. The publisher should use OAuth and download them privately.
- Drive adds an extra copy and an additional transfer step. If storage or download costs become a problem, move the handoff to object storage without changing the publication model.

### YouTube-specific

- Use resumable uploads with chunk retries and persisted session state.
- Quota and upload volume limits can constrain large batches; display quota-related failures and support retry after reset or quota increase.
- Handle video processing rejection, copyright/claim status, account restrictions, made-for-kids settings, metadata validation, and upload size/format rejection as distinct outcomes.
- A scheduled timestamp is not proof of publication; reconcile the video resource and expose errors.
- Keep the user in control of privacy, audience, title, description, and publishing time.

### Vercel/runtime

- Vercel Functions are request handlers with bounded duration and temporary filesystem, not a shared mounted folder or durable worker disk.
- Do not upload MP4 bytes through the Snipcast API. The local app talks directly to Drive with OAuth/resumable upload; the publisher streams from Drive to YouTube.
- Use Vercel for API/OAuth/status endpoints and a durable queue/workflow for dispatch. For production-size uploads, use a persistent worker host or prove that chunked/resumable transfers can fit the selected Vercel runtime limits.
- Postgres is the durable source of job state; queue messages are wakeups, not the only record of pending work.
- Add rate limits, per-user authorization checks, job ownership checks, event logs, metrics, and alerting before supporting multiple users.

## 9. Failure handling matrix

| Failure | Expected behavior |
| --- | --- |
| Local app exits during Drive upload | Resume the saved Drive session while valid; if it expired, verify whether the file completed before starting a new session. |
| Drive file moved/deleted or permission revoked | Mark clip `needs_attention`; ask user to restore access or re-stage it. |
| OAuth token revoked/expired | Mark connection `needs_reauthorization`; pause affected jobs. |
| Queue unavailable | Keep publication `queued` in Postgres; dispatcher re-enqueues it later. |
| Worker crashes during YouTube upload | Resume persisted resumable session if valid; otherwise reconcile before starting a new insert. |
| YouTube accepted upload but response was lost | Mark `unknown`; reconcile session/video before retrying. Never blind-retry a new insert. |
| Schedule becomes past before upload | Stop and ask whether to choose a new time or publish now; never silently set a past `publishAt`. |
| YouTube processing fails | Keep YouTube video ID and provider reason; let user revise/re-upload deliberately. |
| Duplicate queue delivery | Database lease plus state check ensures only one publisher attempt owns the publication. |
| Local clip cleanup occurs early | Do not delete before Drive upload verification; retain local copy until configured cleanup condition is met. |

## 10. Deployment recommendation

### Prototype / single operator

- Local Snipcast for clipping and direct Drive upload.
- One Vercel project for UI and API.
- Managed Postgres for app state.
- A small persistent publisher worker on a host that supports long-running background jobs.
- Google Drive and YouTube OAuth for the operator's own account.

This reduces initial operational complexity while avoiding serverless upload timeouts. Vercel Cron may kick a dispatcher, but the database remains the durable queue/outbox.

### Multi-user product

- Add tenant-scoped users and connections, token encryption/key rotation, job ownership, abuse limits, per-user queue quotas, audit/retention policies, Google OAuth verification, privacy policy and user support processes.
- Consider Vercel Queues/Workflows for orchestration if each stage can checkpoint and complete within function limits; keep media transfer resumable and state durable.
- Add object storage as an alternative to Drive if users don't want Snipcast to operate inside their personal Drive or if transfer/storage limits become material.

## 11. Phased implementation plan

### Phase 0 — Confirm assumptions

- Confirm single-operator versus multi-user target.
- Decide whether users choose an existing Drive folder or Snipcast creates a dedicated folder.
- Decide whether clips remain in Drive after publishing and for how long.
- Confirm first publisher host and current Vercel plan/runtime limits.
- Confirm OAuth consent mode, test-user workflow, allowed scopes, and production verification path.

### Phase 1 — Drive staging contract

- Version the manifest schema.
- Add Drive connect, folder selection/creation, resumable local uploads, checksum verification, and a staged batch status.
- Keep clip-only mode functional without Google credentials.

### Phase 2 — Hosted job control

- Add hosted auth/session, Postgres schema, batch submission, job ownership, durable outbox/queue, status endpoint, and event history.
- Import manifests idempotently and reject invalid or conflicting input.

### Phase 3 — YouTube publisher

- Add OAuth, explicit channel selection, resumable `videos.insert`, private `publishAt`, persisted YouTube IDs, state machine, reconciliation, and an `unknown` manual recovery state.
- Start with one clip and private test publication before enabling scheduled public releases.

### Phase 4 — Hardening and rollout

- Test revocation, network loss at each upload stage, duplicate queue delivery, worker termination, Drive file deletion, missed schedules, quota exhaustion, and daylight-saving transitions.
- Add alerting, secure token operations, retention controls, support/recovery UI, and Google verification needed for the intended audience.

## 12. Decisions to review before implementation

1. Is this for one operator or for multiple Snipcast users? Multi-user OAuth/token security changes the project substantially.
2. Should Snipcast create its own Drive folder, or must users select arbitrary existing folders?
3. Should Drive be long-term clip storage or only temporary staging?
4. Is a separate persistent worker acceptable, or is running the publisher entirely on Vercel a hard requirement?
5. What should happen if a clip misses its schedule: reschedule automatically, hold for review, or publish immediately only after explicit approval?
6. Is one YouTube channel per batch enough for the first release?

## 13. Relevant official references

- [Google Drive API scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)
- [Google Picker overview](https://developers.google.com/workspace/drive/picker/guides/overview)
- [Google Drive file search](https://developers.google.com/workspace/drive/api/guides/search-files)
- [Google Drive resumable uploads](https://developers.google.com/workspace/drive/api/guides/manage-uploads)
- [Google Drive file downloads](https://developers.google.com/workspace/drive/api/guides/manage-downloads)
- [YouTube authorization](https://developers.google.com/youtube/data/guides/authentication)
- [YouTube video resource and `publishAt`](https://developers.google.com/youtube/data/reference/rest/v3/videos)
- [YouTube resumable uploads](https://developers.google.com/youtube/data/guides/using_resumable_upload_protocol)
- [Vercel function limitations](https://vercel.com/docs/functions/limitations)
