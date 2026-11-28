# Night questions

Open owner questions from the unattended night runs. Each has the safe default the PR shipped.

## Task 95 — Strava webhook idempotency

- **Is per-instance (in-memory) dedupe enough, or do you want a DB table of processed Strava event ids?** Default shipped: in-memory per warm instance, plus a DB check that a `create` for an already-stored activity is skipped. A duplicate can still cost one extra sync on a cold instance, never a duplicate run (the import upserts on the Strava id). A table would need a migration; not added.

## Task 227 — Academy coach invite flow

- **When an invited trainee joins through the coach's link, should they be paired to that coach automatically?** Default shipped: no — the join only marks the invite accepted with the inviting coach as the suggestion; the manager still pairs (the academy hierarchy of 2026-10-06). The mail is dry-run only (built and returned, never sent), and the landing page `/academy/join?invite=` is not built yet.
