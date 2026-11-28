# Night questions

Open owner questions from the unattended night runs. Each has the safe default the PR shipped.

## Task 95 — Strava webhook idempotency

- **Is per-instance (in-memory) dedupe enough, or do you want a DB table of processed Strava event ids?** Default shipped: in-memory per warm instance, plus a DB check that a `create` for an already-stored activity is skipped. A duplicate can still cost one extra sync on a cold instance, never a duplicate run (the import upserts on the Strava id). A table would need a migration; not added.

## Task 212 — anonymous polls never return voter names

- **Staff used to see names on an anonymous poll (the badge said "אנונימי לרצים"). Now nobody does, staff and the super user included; staff get the count per option and the "who hasn't answered" list (not a choice). Is that the rule you want, or should one role (e.g. the poll's creator) keep names?** Default shipped: nobody sees names on an anonymous poll; the badge now reads "אנונימי — בלי שמות".
