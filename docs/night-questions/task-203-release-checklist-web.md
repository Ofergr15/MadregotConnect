# Task 203 — web release checklist

- **Rollback: is "Vercel Instant Rollback, then reset the `production` branch to the previous SHA" the procedure you want, or should `daily-release.yml` get a `rollback` dispatch input that does both?** Default shipped: the two manual steps, documented in `docs/release-checklist-web.md` §7; no workflow change.
