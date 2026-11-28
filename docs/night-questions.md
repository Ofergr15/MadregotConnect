# Night questions

Open owner questions from the unattended night runs. Each has the safe default the PR shipped.

## Task 95 — Strava webhook idempotency

- **Is per-instance (in-memory) dedupe enough, or do you want a DB table of processed Strava event ids?** Default shipped: in-memory per warm instance, plus a DB check that a `create` for an already-stored activity is skipped. A duplicate can still cost one extra sync on a cold instance, never a duplicate run (the import upserts on the Strava id). A table would need a migration; not added.

## Task 226 — Academy weekly report anchors + dry-run preview

- **The km column counts the Monday activity week inside the reported plan week (watch's numbers). If the report day is ever set to Sunday, that activity week is still running when the mail goes — send on Monday only, or keep the configurable day?** Default shipped: day stays configurable (default Monday, when both weeks are complete); the mail's note names the exact Mon–Sun dates the km cover.
- **Should an academy coach be able to preview (dry run) only their own trainees' rows?** Default shipped: yes — coach sees own rows and no recipient addresses; the manager sees the whole mail exactly as it would go.
