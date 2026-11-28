# Night questions

Open owner questions from the unattended night runs. Each has the safe default the PR shipped.

## Task 95 — Strava webhook idempotency

- **Is per-instance (in-memory) dedupe enough, or do you want a DB table of processed Strava event ids?** Default shipped: in-memory per warm instance, plus a DB check that a `create` for an already-stored activity is skipped. A duplicate can still cost one extra sync on a cold instance, never a duplicate run (the import upserts on the Strava id). A table would need a migration; not added.

## Task 228 — CI as parallel jobs

- **Push the workflow change.** This machine's GitHub token has no `workflow` scope, so the `.github/workflows/ci.yml` commit is local only (see the PR body for the exact command). Default: nothing changes in CI until you push it.
- **Branch rule.** The required status stays `check` (now an aggregator job), so no settings change is needed. Default: keep it; if you'd rather require each job by name, change the branch rule after the first green run.
