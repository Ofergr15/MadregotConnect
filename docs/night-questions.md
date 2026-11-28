# Night questions

Open owner questions from the unattended night runs. Each has the safe default the PR shipped.

## Task 95 — Strava webhook idempotency

- **Is per-instance (in-memory) dedupe enough, or do you want a DB table of processed Strava event ids?** Default shipped: in-memory per warm instance, plus a DB check that a `create` for an already-stored activity is skipped. A duplicate can still cost one extra sync on a cold instance, never a duplicate run (the import upserts on the Strava id). A table would need a migration; not added.

## Task 231 — /dashboard bundle split

- **A loading state when the share sheet opens for the first time?** It now downloads on the first tap (~1 s on a slow phone). Default shipped: no placeholder, the sheet appears when its code arrives, same as the other on-demand sheets on this screen. Say if you want a spinner.
