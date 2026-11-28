# Night questions

Open owner questions from the unattended night runs. Each has the safe default the PR shipped.

## Task 95 — Strava webhook idempotency

- **Is per-instance (in-memory) dedupe enough, or do you want a DB table of processed Strava event ids?** Default shipped: in-memory per warm instance, plus a DB check that a `create` for an already-stored activity is skipped. A duplicate can still cost one extra sync on a cold instance, never a duplicate run (the import upserts on the Strava id). A table would need a migration; not added.

## Task 235 — round-8 bug hunt (src/app/api)

- **Manual runs: caps of 300 km and 48 h per entry, and no date after tomorrow (Israel).** Default shipped: yes. A future-dated run used to count on next week's leaderboard. If you'd rather allow logging a planned run ahead of time, say so.
- **Champions: refuse a race date after today.** Default shipped: yes, so a result can't reach the board before the race is run.
