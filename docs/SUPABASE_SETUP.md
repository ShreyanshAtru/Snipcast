# Supabase setup for Task 1

This configures Supabase Auth and the private clip bucket. FFmpeg continues to run on the local computer. The upload flow is a later task.

## 1. Create the project

Create a Supabase project and keep its database password in your password manager. In the project settings, copy the Project URL and the publishable key (`sb_publishable_...`, or the legacy `anon` key). The publishable key is intended for the app; never put a `service_role` or secret key in the local app, browser, or repository.

## 2. Apply the database and storage migration

In the Supabase Dashboard, open **SQL Editor**, create a query, paste the contents of [`supabase/migrations/202612100001_user_owned_clips.sql`](../supabase/migrations/202612100001_user_owned_clips.sql), and run it. It creates `batches` and `clips`, enables owner-based row security, and creates a private `clips` bucket with per-user folder policies.

## 3. Configure email sign-in

In **Authentication → URL Configuration**, set the Site URL to the local app origin (by default `http://127.0.0.1:8787`) and allow that URL for redirects. In **Authentication → Providers**, enable Email. For initial testing, email confirmation can remain enabled; the app shows a message to check email before signing in. The callback uses the current app origin.

Create two separate test accounts, User A and User B. Use them only for the isolation check.

## 4. Configure and start the local app

Add these values to the repository `.env` file (create it from `.env.example` if needed):

```dotenv
SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
SUPABASE_PUBLISHABLE_KEY=sb_publishable_YOUR_KEY
```

Keep `SESSION_SECRET` set to a long random value. Do not add a service-role key. Restart the app after editing `.env`; the sign-in screen should show **SUPABASE** and allow email/password account creation or sign-in.

## 5. Run the two-user isolation checkpoint

Install the root test-script dependency first with `npm ci` if `node_modules/` is not present. The local UI dependencies are installed separately by `npm ci --prefix web`.

From the repository root, set the following environment variables in your shell using the two test accounts:

```sh
export SUPABASE_URL='https://YOUR_PROJECT_REF.supabase.co'
export SUPABASE_PUBLISHABLE_KEY='sb_publishable_YOUR_KEY'
export SUPABASE_TEST_USER_A_EMAIL='user-a@example.test'
export SUPABASE_TEST_USER_A_PASSWORD='...'
export SUPABASE_TEST_USER_B_EMAIL='user-b@example.test'
export SUPABASE_TEST_USER_B_PASSWORD='...'
node scripts/test_supabase_isolation.mjs
```

The script signs in as both users, creates a disposable batch and small fixture object as A, then checks that B cannot read, update, delete, download, or overwrite A's data. It also verifies that only the database finalizer can mark an uploaded clip staged. It cleans up the fixture as A and uses no privileged key. Run migration 002 in the section below before using the current version of the script.

The Task 1 live RLS checkpoint has passed for this project. The local UI/API can also be built and tested without a Supabase project.

## Enable local clip uploads

Task 2 adds a migration that narrows clip-row write permissions and installs the database function used to finalize uploads. In **SQL Editor**, run [`supabase/migrations/202612100002_verified_clip_uploads.sql`](../supabase/migrations/202612100002_verified_clip_uploads.sql) after migration 001. Then rebuild and restart the local app:

```sh
npm run build --prefix web
bash scripts/start.sh
```

When a batch finishes clipping, open it under **My batches** and choose **Upload ready clips**. Uploads go from the local app directly to the user's private bucket using resumable TUS chunks. The app checks the local SHA-256 against FFmpeg's checksum, then the database finalizer confirms the Storage object exists and records the byte size before marking the clip `staged`. The full video bytes are not sent through a Vercel Function.

The resumable upload checkpoint is: clip a short sample, upload it, verify the staged status/size/checksum in the `clips` row, and confirm the same user's objects appear in the private bucket. The test script above also checks that a signed-in client cannot directly mark a clip staged. Note the Supabase project/bucket file-size limits; upload failures are shown in the local app and can be retried.
