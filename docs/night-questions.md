# Night questions

Open owner questions from the unattended night runs. Each has the safe default the PR shipped.

## Task 95 — Strava webhook idempotency

- **Is per-instance (in-memory) dedupe enough, or do you want a DB table of processed Strava event ids?** Default shipped: in-memory per warm instance, plus a DB check that a `create` for an already-stored activity is skipped. A duplicate can still cost one extra sync on a cold instance, never a duplicate run (the import upserts on the Strava id). A table would need a migration; not added.

## Task 224 — Academy trainee week view API

- **Headline order is watch → pace → reps → distance. Should reps outrank the searched pace block on an interval day that no watch workout drove?** Default shipped: pace first (CLAUDE.md order of the engines after the watch); every engine's own answer is still on the row, so a client can show reps instead without a server change.
