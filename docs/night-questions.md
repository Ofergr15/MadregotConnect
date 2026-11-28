# Night questions

Open owner questions from the unattended night runs. Each has the safe default the PR shipped.

## Task 95 — Strava webhook idempotency

- **Is per-instance (in-memory) dedupe enough, or do you want a DB table of processed Strava event ids?** Default shipped: in-memory per warm instance, plus a DB check that a `create` for an already-stored activity is skipped. A duplicate can still cost one extra sync on a cold instance, never a duplicate run (the import upserts on the Strava id). A table would need a migration; not added.

## Task 218 — spectator board: shared 5 s snapshot

- **Is up to 5 s of staleness OK for fans (a new split, a stop-sharing, a map opt-in can take that long to show)?** Default shipped: yes, on by default; `RACE_LIVE_SPECTATOR_CACHE=0` turns it off. Responses are `private, max-age=5`, not a public CDN cache (the board is member-gated and per-viewer).
