# Task 196 — push dry run

- **Turn on `PUSH_DRY_RUN=1` for Vercel preview deployments?** Default shipped: off everywhere; tests use `setPushDryRun`. When on, every push walks the full pipeline and writes `push_deliveries` rows marked `dry-run` (counted as muted on the push-health screen), and nothing reaches a phone. Dead-token pruning on 404/410 already existed; a dry run exercises it only from a test simulator.
