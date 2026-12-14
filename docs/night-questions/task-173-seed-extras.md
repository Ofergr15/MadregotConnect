# Task 173 — seed-dev: races, weekly summaries, academy, chat

- **Is there a dev Stream app for chat?** Chat lives in Stream, not the database, and the app's `STREAM_*` keys point at the production Stream app. Default shipped: the seed posts chat lines only with `--chat` and only with keys passed as `SEED_STREAM_API_KEY` / `SEED_STREAM_SECRET`; a plain `--apply` never touches Stream. If there is no separate dev Stream app, leave `--chat` unused.
- **Staff roles on the seed's two staff rows.** #233 left them `runner` (the column default). Default: the first is `coach`, the second `academy_coach`, so the academy screens have a coach with a caseload.
