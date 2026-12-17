# Snipcast

![Snipcast YouTube channel connections screen](docs/assets/snipcast-connections.jpg)

Snipcast turns a video on a user's computer into short vertical clips, then will let that user schedule the clips for YouTube from a hosted Snipcast account.

## Current state

The clipper runs locally. It uses native FFmpeg to create clips, tracks local batches, and writes a `handoff.json` containing clip paths, file sizes, SHA-256 checksums, and publishing metadata. Finished clips upload to private Supabase Storage. The hosted Vercel app provides account sign-in, the cloud library, YouTube OAuth, multi-channel selection, and the scheduling UI. Scheduling is dispatched through Inngest; a server-only worker uploads clips to YouTube using resumable chunks and schedules them private until their release time. The implementation is present; live upload, hosted isolation, OAuth, and publishing checkpoints remain. See [`docs/VALIDATION.md`](docs/VALIDATION.md) for status and [`docs/HOSTED_SETUP.md`](docs/HOSTED_SETUP.md) for setup.

## Publishing flow

```text
Local Snipcast UI and FFmpeg
  → upload finished clips to a private Supabase Storage bucket
  → Supabase Postgres stores batches, schedules, and publishing state
  → hosted Snipcast UI lets the user manage and schedule their clips (implemented; live checkpoint pending)
  → hosted API validates a 15-minute to 12-hour publishing window and emits an Inngest event
  → Inngest worker uploads resumable chunks to the user's connected YouTube channel
  → YouTube keeps the upload private and makes it public at its scheduled release time
```

Users sign in with Supabase Auth. Clips live in one private bucket under a user-specific path such as `<user_id>/<batch_id>/<clip_id>.mp4`; Storage policies restrict access to that user's files. Each user can connect multiple YouTube channels through separate Google OAuth grants and choose the destination channel for each scheduled clip.

Vercel hosts the Snipcast website and API. FFmpeg stays on the user's computer. Inngest durably runs the upload and waits for the release time; Supabase stores per-user clips, OAuth credentials (encrypted server-side), schedules, and publishing state. The browser never receives Google refresh tokens or resumable upload URLs.

## Run the current local app

Requirements: Python 3.11+, Node.js 20+, FFmpeg/ffprobe, and Redis (available directly or through Docker Compose).

```bash
bash scripts/setup.sh
bash scripts/start.sh
```

Open <http://127.0.0.1:8787>. By default, sign in using `APP_PASSWORD` from `.env`; after configuring Supabase as described in [`docs/SUPABASE_SETUP.md`](docs/SUPABASE_SETUP.md), sign in with a Supabase email account instead. Setup creates local credentials and does not overwrite an existing `.env`. The start script runs the local API, clipping worker, dispatcher, and Redis service, and streams API/worker/dispatcher logs to the terminal while saving them under `data/`.

Set `MEDIA_ROOT` in `.env` to a directory containing both the source video and output destination. File browsing and FFmpeg run on the computer hosting the local app.

## Create clips

Choose a source video and output directory, set a new folder name, clip length, framing, and publishing metadata. Title templates may use `{video_name}` and `{part}`, for example `{video_name} — Part {part}`; for a fixed title, write it without braces. Preview, then start the batch. Completed MP4s and `handoff.json` are saved in the batch output folder. The local app can upload finished clips to Supabase; the manifest records transfer metadata but by itself does not upload, schedule, or publish clips.

## Main code entry points

- `web/src/main.tsx`: current local React interface
- `hosted/src/main.tsx`: hosted clip library and schedule editor
- `hosted/api/youtube/`: Vercel OAuth, channel management, and token-refresh API handlers
- `hosted/api/publications.ts`: authenticated schedule creation, edits, cancellation, and Inngest dispatch
- `hosted/api/inngest.ts`: Inngest Vercel endpoint for the publisher function
- `hosted/server/publication-worker.mjs`: resumable YouTube upload, release scheduling, and status reconciliation
- `hosted/server/publications.mjs`: schedule payload validation and 12-hour window
- `hosted/server/youtube.mjs`: Supabase user verification and encrypted Google-token helpers
- `app/main.py`: local FastAPI routes for login, browsing, batches, clips, and handoff download
- `app/service.py`: batch validation and creation
- `app/tasks.py`: local Celery jobs and FFmpeg processing
- `app/media.py`: FFmpeg/ffprobe operations and local path checks
- `app/db.py`: local SQLite job and clip state
- `app/handoff.py`: portable handoff document
- `app/google_oauth.py`, `app/google_drive.py`, `app/youtube.py`, `app/publisher.py`: local Google/publisher integration foundations, separate from the hosted YouTube OAuth flow
- `docs/IMPLEMENTATION_TASKS.md`: prioritized build plan and first test checkpoint
- `AGENTS.md`: repository map and boundaries for coding agents
- `docs/ARCHITECTURE.md`: local, hosted, and publishing component boundaries
- `docs/VALIDATION.md`: implementation and live-checkpoint status
- `docs/SUPABASE_SETUP.md`: project configuration and two-user RLS checkpoint steps
- `docs/HOSTED_SETUP.md`: hosted app setup, YouTube OAuth, Inngest, and publishing checks
- `supabase/migrations/202612110002_youtube_oauth_connections.sql`: private YouTube connections, OAuth state, and publication-channel ownership

The older Drive-first proposal in `docs/system-design-drive-youtube.md` is superseded by the Supabase plan above and the implementation checklist.

## Validation

Build the local frontend with `npm run build --prefix web` and the hosted frontend with `npm run build --prefix hosted`. Run hosted publisher tests with `node --test hosted/tests/*.test.mjs`. Run backend tests with `python -m pytest` after installing the development test dependencies.
