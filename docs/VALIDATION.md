# Validation and acceptance

## Current checkpoint

- The local app creates FFmpeg clips and a versioned `handoff.json` manifest.
- Focused backend coverage checks clip completion, handoff contents, authentication, path containment, pause/resume, changed source detection, and preservation of unrelated output files.
- Google OAuth, Drive, and YouTube adapters have unit coverage with mocked API responses. No real Google account or live upload has been used.
- No YouTube publication or Drive staging is wired into the local UI yet.

## Not validated here

- End-to-end Celery-to-Redis delivery and macOS execution should be checked locally.
- Browser visual testing and real Google OAuth consent have not been performed.
- Google API quota, OAuth verification, and resumable upload behavior require a test account and a small private video.

## Local acceptance check

1. Run `bash scripts/setup.sh` and `bash scripts/start.sh`. Confirm the API, worker, and dispatcher start.
2. Select a short test video under `MEDIA_ROOT`, choose a new output folder, and create a clipping batch.
3. Confirm the batch completes, each MP4 plays, and `handoff.json` lists relative clip paths, file sizes, and checksums.
4. Pause and resume a longer clipping batch; confirm already completed clips are reused.
5. Confirm an unrelated file in the output folder is preserved.

## Publishing acceptance, when integrated

Use a dedicated Google test account and private visibility. Verify OAuth consent and revocation, Drive staging, one resumable YouTube upload, timeout recovery, duplicate queue delivery, quota errors, token refresh, and future publication time handling before enabling public uploads.
