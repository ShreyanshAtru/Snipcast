# Hosted Snipcast setup

The `hosted/` app is the web library and schedule editor. The local clipper remains in `web/` and continues to run FFmpeg on the user's computer. Both apps use the same Supabase project and the authenticated user's own session. The hosted browser uses only the Supabase publishable key; do not configure a service-role key in Vite or Vercel.

## 1. Apply the database migrations

Apply migrations in timestamp order. After `202612100001_user_owned_clips.sql` and `202612100002_verified_clip_uploads.sql`, run [`202612100003_scheduled_publications.sql`](../supabase/migrations/202612100003_scheduled_publications.sql) and [`202612110001_restrict_clip_row_deletes.sql`](../supabase/migrations/202612110001_restrict_clip_row_deletes.sql). Migration 003 creates `publications`, links each job to a clip owned by the same user, allows scheduling only staged clips, and limits browser writes. Migration 004 removes direct client deletion of clip rows.

## 2. Configure Google OAuth and YouTube connections

After migrations 001–004, run [`202612110002_youtube_oauth_connections.sql`](../supabase/migrations/202612110002_youtube_oauth_connections.sql). It creates owner-scoped YouTube connection metadata, server-only OAuth state and pending-channel tables, and an optional owner-matched channel reference on publications. Refresh tokens are encrypted by the hosted API before storage. Browser roles can read connection metadata, but cannot read or write encrypted tokens or OAuth state.

In Google Cloud Console:

1. Enable **YouTube Data API v3**.
2. Configure the OAuth consent screen. During development, add your Google accounts as test users.
3. Create an OAuth client with type **Web application**.
4. Add the hosted API callback as an authorized redirect URI: `https://YOUR_HOSTED_DOMAIN/api/youtube/callback`. Use a separate localhost callback URI/client for local development if needed.
5. Keep the client secret private. The app requests `youtube.upload` and `youtube.readonly` plus OpenID email so it can upload videos and show the Google identity/channel authorized.

Add these **server-only** Vercel environment variables to the hosted project. Use Preview and Production values appropriate to each environment:

```dotenv
SUPABASE_SERVICE_ROLE_KEY=...       # secret; never add a VITE_ prefix
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
GOOGLE_REDIRECT_URI=https://YOUR_HOSTED_DOMAIN/api/youtube/callback
HOSTED_APP_URL=https://YOUR_HOSTED_DOMAIN
YOUTUBE_TOKEN_ENCRYPTION_KEY=...    # base64 for 32 random bytes
```

The API also uses `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` to validate the signed-in Supabase user. The service-role key, Google client secret, and token-encryption key must never be exposed as Vite variables. Generate a key with `openssl rand -base64 32` and keep the same key available for every function instance and deployment that must decrypt existing tokens. Rotating it requires re-encrypting stored tokens first.

The YouTube publisher is implemented as an Inngest function served from `/api/inngest`. After migration `202612110002_youtube_oauth_connections.sql`, apply [`202612120001_publication_worker.sql`](../supabase/migrations/202612120001_publication_worker.sql) and [`202612120002_service_role_clip_read.sql`](../supabase/migrations/202612120002_service_role_clip_read.sql). Connect the Vercel project to Inngest (or set `INNGEST_EVENT_KEY` and `INNGEST_SIGNING_KEY` manually), then deploy and confirm the `snipcast` app and publisher function are synced in Inngest. See the [Inngest Vercel deployment guide](https://www.inngest.com/docs/durable-execution/deploying-functions/platforms/vercel).

For local OAuth testing, use Vercel Functions locally (`vercel dev` from `hosted/`) with these server variables in a gitignored local env file and configure the matching localhost callback in Google Cloud. Vite's `npm run dev` serves only the frontend; it does not run the `/api/youtube/*` functions.

The OAuth callback uses a one-time hashed `state`, offline access, and server-side code exchange. If Google returns multiple channels for the authorized account, the Connections screen asks which ones to save. Connecting additional Google accounts starts a separate consent flow. Disconnecting clears Snipcast's encrypted token for that channel; users can also revoke the broader Google app grant in their Google Account settings.

For an External OAuth app left in Testing, Google says authorizations and refresh tokens for non-basic scopes such as YouTube expire after seven days. That is fine for an initial connection check, but users will need to reconnect during testing; publishing to broader audiences requires completing Google's applicable consent-screen publishing and verification steps. See [Google's app-audience guidance](https://support.google.com/cloud/answer/15549945?hl=en).

## 3. Run the hosted app locally

Create `hosted/.env.local`:

```dotenv
VITE_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_YOUR_KEY
```

Then run:

```sh
npm ci --prefix hosted
npm run dev --prefix hosted
```

Open the Vite URL shown in the terminal. Add that origin (for example `http://127.0.0.1:5173`) to Supabase **Authentication → URL Configuration → Redirect URLs**. Email/password sign-up and sign-in use the existing Supabase Auth users.

## 4. Deploy the hosted app

For a separate Vercel project, import this repository and set **Root Directory** to `hosted`. Vercel will use `npm run build` and `dist`. Add `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` as project environment variables, then add the production domain to Supabase Auth's allowed redirect URLs. These Vite values are public client configuration; never add a Supabase secret/service-role key here.

## 5. Hosted and publishing checkpoints

1. Finish a local clip batch, upload it from **My batches**, and wait for each clip to show `staged`.
2. Sign into the hosted app as that same user. Verify the batch and clips appear and that a clip can be downloaded through the short-lived signed link.
3. Sign in as a second test user. Verify the first user's batch/clips and schedules are absent and their private files cannot be opened.
4. As the first user, schedule one clip in the future, edit the title/time, cancel it, and create another schedule. Verify records in `publications` have UTC `scheduled_at`, the user's IANA `timezone`, and expected queued/cancelled status.

You can also automate the database part of the two-user check. Set the same six `SUPABASE_*` variables used in [`SUPABASE_SETUP.md`](SUPABASE_SETUP.md#5-run-the-two-user-isolation-checkpoint), then run `node scripts/test_supabase_scheduling.mjs`. It creates and cleans up a temporary batch, staged fixture clip, and publication record using the two test accounts; it needs migrations 001, 002, 003, and 004.

The hosted app, OAuth connection management, Inngest endpoint, and YouTube publication worker are implemented. The live two-user/schedule, OAuth/channel, and private end-to-end publishing checkpoints remain to be completed. See [`VALIDATION.md`](VALIDATION.md) for the current checkpoint list. The local uploader continues to mark a batch `ready`; hosted schedules are stored in `publications`.
