# Snipcast repository guide

Snipcast has two app surfaces and a shared Supabase backend:

- `app/` and `web/` are the local clipper. FFmpeg and local media paths stay on the user's computer.
- `hosted/` is the hosted library and publishing control plane. `hosted/api/` contains request handlers; `hosted/server/` contains server-only publishing and OAuth logic.
- `supabase/migrations/` is the ordered database and storage policy history. Add a migration for schema or policy changes; do not edit an applied migration in place.
- `tests/` covers the Python app. `hosted/tests/` covers hosted publishing code. `scripts/` contains setup and live Supabase checks.
- `docs/` contains setup instructions, architecture, implementation history, and validation status.

## Where to start

- For the current feature overview and local run instructions, read `README.md`.
- For component boundaries and data flow, read `docs/ARCHITECTURE.md`.
- For what has passed or still needs a live check, read `docs/VALIDATION.md`.
- For local Supabase setup, read `docs/SUPABASE_SETUP.md`.
- For hosted configuration and publishing setup, read `docs/HOSTED_SETUP.md`.

Keep local clipping independent from hosted publishing: the local app must remain useful if cloud services are unavailable. Keep service-role credentials, Google secrets, refresh tokens, and encryption keys server-side. Local `.env` files other than the safe `.env.example`, `data/`, and build outputs are machine or runtime state and must stay out of commits.

When changing behavior, update the relevant tests and setup/validation docs. Never claim a live integration checkpoint passed based only on unit tests or implementation code.
