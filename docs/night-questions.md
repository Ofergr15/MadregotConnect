# Night questions

Open owner questions from the unattended night runs. Each has the safe default the PR shipped.

## Task 95 — Strava webhook idempotency

- **Is per-instance (in-memory) dedupe enough, or do you want a DB table of processed Strava event ids?** Default shipped: in-memory per warm instance, plus a DB check that a `create` for an already-stored activity is skipped. A duplicate can still cost one extra sync on a cold instance, never a duplicate run (the import upserts on the Strava id). A table would need a migration; not added.

## Task 189 — attendance: member self check-in

- **Should self check-in be limited to a time window around a practice (e.g. 60 min before to 90 min after), or to days with a session?** Default shipped: any time on the same Israel date, today only, active members only; it is a claim the coach confirms through the existing `PUT /api/attendance/presence` (staff marking already existed, so this PR adds only the member side + a staff day view `GET /api/attendance/checkins`). A self check-in never writes `practice_presence`.
