# Validation and acceptance

This page is the status index for implementation and live integration checks. A feature being implemented or covered by unit tests does not mean its external-service checkpoint has passed.

## Current checkpoints

| Area | Implementation | Live or end-to-end checkpoint |
| --- | --- | --- |
| Local clipping and handoff | Implemented: FFmpeg clips, SQLite job state, checksums, and versioned `handoff.json`. | Run the local acceptance flow below on the target computer. |
| Supabase identity and row isolation | Implemented. | The two-user RLS/Storage isolation checkpoint is recorded as passed in `docs/SUPABASE_SETUP.md`. |
| Local clip upload to Supabase Storage | Implemented with resumable upload and server-side verification. | Still needs a real clip upload and staged-object verification. |
| Hosted clip library and schedules | Implemented in `hosted/`. | Two-user visibility and schedule CRUD checkpoint remains to be completed. |
| YouTube OAuth and channel management | Implemented in the hosted API. | Google Console configuration and multi-user, multi-channel checkpoint remain. |
| Inngest YouTube publisher | Worker and dispatch code are present. | End-to-end private upload, interruption recovery, and scheduled release checkpoint remains. |

## Local acceptance check

1. Run `bash scripts/setup.sh` and `bash scripts/start.sh`. Confirm the API, worker, and dispatcher start.
2. Select a short test video under `MEDIA_ROOT`, choose a new output folder, and create a clipping batch.
3. Confirm the batch completes, each MP4 plays, and `handoff.json` lists clip paths, file sizes, and checksums.
4. Pause and resume a longer clipping batch; confirm already completed clips are reused.
5. Confirm an unrelated file in the output folder is preserved.

## Hosted publishing acceptance

Use dedicated test accounts and private visibility. Complete the remaining checks in `docs/SUPABASE_SETUP.md` and `docs/HOSTED_SETUP.md`, including clip staging, two-user isolation, schedule CRUD, OAuth reconnect/revocation, resumable upload recovery, duplicate event delivery, and future release-time handling. Do not enable public posting until the private end-to-end flow has been verified.
