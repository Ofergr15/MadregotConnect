# Night questions

Open owner questions from the unattended night runs. Each has the safe default the PR shipped.

## Task 95 — Strava webhook idempotency

- **Is per-instance (in-memory) dedupe enough, or do you want a DB table of processed Strava event ids?** Default shipped: in-memory per warm instance, plus a DB check that a `create` for an already-stored activity is skipped. A duplicate can still cost one extra sync on a cold instance, never a duplicate run (the import upserts on the Strava id). A table would need a migration; not added.

## Task 190 — private coach notes per athlete

- **Who should see a runner's coach notes?** Default shipped: the same scope as their pain reports (admins + club coaches for club runners; the academy manager + the runner's own academy coaches for trainees); edit/delete by the author or an admin; soft delete. Never the runner (even if staff), never any member response — a test fails if any other file reads `athlete_coach_notes`.
