# Night questions

Open owner questions from the unattended night runs. Each has the safe default the PR shipped.

## Task 95 — Strava webhook idempotency

- **Is per-instance (in-memory) dedupe enough, or do you want a DB table of processed Strava event ids?** Default shipped: in-memory per warm instance, plus a DB check that a `create` for an already-stored activity is skipped. A duplicate can still cost one extra sync on a cold instance, never a duplicate run (the import upserts on the Strava id). A table would need a migration; not added.

## Task 215 — offline gap fill after a phone restart

- **Turn on `RACE_LIVE_GAP_FILL=1` for Valencia?** It estimates the distance a restarted phone missed (offline time × the runner's own pace, at least the straight line, at most 6.5 m/s, nothing past 60 min off), adds it to the track and marks it in `race_positions.gap_fill_m` (migration 365 — file only). Default shipped: off (env flag unset = today's behaviour). Needs 365 pasted to mark the estimate; without it the fill is skipped, not half-done. The viewer does not yet label the estimated part — a follow-up if you turn it on.
