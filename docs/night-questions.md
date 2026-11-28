# Night questions

Open owner questions from the unattended night runs. Each has the safe default the PR shipped.

## Task 95 — Strava webhook idempotency

- **Is per-instance (in-memory) dedupe enough, or do you want a DB table of processed Strava event ids?** Default shipped: in-memory per warm instance, plus a DB check that a `create` for an already-stored activity is skipped. A duplicate can still cost one extra sync on a cold instance, never a duplicate run (the import upserts on the Strava id). A table would need a migration; not added.

## Task 213 — names next to a choice/vote/answer: sweep

- **Pack breakdowns still name an opted-out runner.** `/api/groups/leaderboard` → `groupLeaderboards` (the pack card's per-person km, summed for the pack total and matched by member id on the pack page) still lists people with `leaderboard_opt_out`; the flat club rankings no longer do. Should the opt-out hide them inside their own pack too? Default shipped: no — the pack card needs them for its total, and the pack sees each other at practice anyway.
- **Event registrations (`/api/events/[id]/registrations`, any member) and the practice lineup (`/api/attendance/lineup`, yes-answers only) name people next to their answer, with no opt-out column.** Want a "don't show me in who's coming" switch? Default shipped: no change (no such flag exists).
