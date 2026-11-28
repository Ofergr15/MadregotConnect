# Night questions

Open owner questions from the unattended night runs. Each has the safe default the PR shipped.

## Task 95 — Strava webhook idempotency

- **Is per-instance (in-memory) dedupe enough, or do you want a DB table of processed Strava event ids?** Default shipped: in-memory per warm instance, plus a DB check that a `create` for an already-stored activity is skipped. A duplicate can still cost one extra sync on a cold instance, never a duplicate run (the import upserts on the Strava id). A table would need a migration; not added.

## Task 217 — end-to-end race replay test

- **The replay is inline, not #250's `dryrun.ts` fixture (same seed, gun, corral spread and paces), so it runs on main without #250. Switch it to the fixture once #250 merges?** Default shipped: inline. It asserts the live board, not #291's `/results` route, because that route is not on main yet. The final assertion is the board's finish times = the typed chip times, in order.
