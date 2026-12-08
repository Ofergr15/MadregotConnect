# Task 167 — Feature-flag audit

- **Which enablement keys are rolled out or dead?** Default shipped: nothing removed. `docs/flags-audit.md` lists all 113 keys (100 have no reader in this repo — the native app reads them), the `*_FOR_ALL` constants (4 have been `true` for 5–6 weeks, 2 `false` for 7–8 weeks) and a read-only SQL query to run in the Supabase editor that finds club-wide-on and never-used keys. Removal is step-by-step PRs after that answer.
