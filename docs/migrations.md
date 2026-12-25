# Migration files

`supabase/migrations/NNN_name.sql`: a three-digit number, unique, then a snake_case name.
`src/__tests__/migrationNumbersUnique.test.ts` fails otherwise.

- **Unique**, because the Supabase CLI records each migration by its number alone
  (`supabase_migrations.schema_migrations.version`). Two files with one number can't both be recorded,
  so `supabase db push` and `supabase migration repair` can't be used on them.
- **Three digits**, because the CLI orders numbers as text and `migrationOrder()`
  (`src/lib/supabase/migration-schema.ts`) orders them as numbers. Both orders agree only while every
  number has the same width. So name a new file by hand with the next free number. Don't use
  `supabase migration new`, which writes a 14-digit timestamp.

Production is still pasted by hand in the Supabase SQL editor. Nothing here runs a migration.

## Renumbered 2026-12-25

Five numbers were used twice. In each pair, the file with fewer references moved to a free number.
Nothing in it changed but its first comment line. No later migration depends on any of the five, so a
database built from these files in order ends up the same.

| Was | Now | Kept the old number |
|---|---|---|
| `105_feedback_resolved_at.sql` | `124_feedback_resolved_at.sql` | `105_academy_tests.sql` |
| `141_merge_same_clock_twins.sql` | `180_merge_same_clock_twins.sql` | `141_academy_coach_decisions.sql` |
| `157_run_meetups_v2.sql` | `181_run_meetups_v2.sql` | `157_story_instances.sql` |
| `165_activity_workout_title.sql` | `182_activity_workout_title.sql` | `165_athlete_auth_presence.sql` |
| `213_day_session_late.sql` | `204_day_session_late.sql` | `213_notifications_seen_at.sql` |

Renaming a file changes nothing in a database, so there's nothing to re-run. Whether each of the ten is
pasted into production isn't checked here. A comment elsewhere that says "migration 105" still means academy tests,
and the same goes for the other four numbers.

## Applying with the workflow (`.github/workflows/migrations.yml`)

Manual only, from the Actions page (needs write access). Dev first, then production after Ofer's approval. A dry run
unless dispatched with `apply` ticked. Until the setup below exists, every job stops at its first step.

Each job, in order:
1. `scripts/migrations/preflight.sh` (read-only): file names and numbers are clean, the database has the CLI's
   history table with rows, and at most `max_pending` (default 5) migrations are waiting. The list goes in the
   run's summary.
2. Production only: the newest Supabase backup is under 26 hours old (when the optional token is set; otherwise the
   job warns and Ofer checks Database › Backups before approving).
3. `supabase db push --dry-run`: what the CLI would run.
4. With `apply`: `supabase db push`. The CLI records each migration in `supabase_migrations.schema_migrations`.

The production job runs only with `to_prod` ticked, only after the dev job passed, and only once Ofer approves it
in the Actions page (a required reviewer on the `migrations-prod` environment). The owner's recorded approval of
the migration itself (design/patrick/decisions-log.md) still comes first; the workflow doesn't replace it.

### One-time setup (Ofer, about 30 minutes; nothing here runs from the repo)

1. **Dev matches production.** The dev project (`rtcgklespcwvxashhamh`) isn't wired to anything today. Give it
   production's schema, no data: `pg_dump "$PROD_DB_URL" --schema=public --schema-only --no-owner --no-privileges
   > schema.sql`, then `psql "$DEV_DB_URL" -f schema.sql` (see docs/backups.md for the URLs and versions).
2. **Baseline the history on both.** Production has no CLI history: everything was pasted by hand. Write down the
   numbers that are already pasted (all of them except those docs/migrations-pending.md lists as not pasted), then
   record exactly those as applied, without running them:
   `supabase migration repair --db-url "$DB_URL" --status applied 000 001 002 …` (once on dev, once on prod).
   This is the only step that writes, and it writes only to the history table. A wrong baseline shows up at once:
   the next dry run lists files that are already in the database, and the preflight stops at more than 5.
3. **GitHub environments** (repo Settings › Environments):
   - `migrations-dev`: secret `DB_URL`, dev's session pooler URL (port 5432, never 6543).
   - `migrations-prod`: secret `DB_URL`, production's; **Required reviewers: Ofer**; deployment branches: `main` only.
     Optional: secret `SUPABASE_ACCESS_TOKEN` (a Supabase access token) and variable `PROJECT_REF`
     (`zrrklhonqtzycayjdbor`) for the backup check.
4. **First run:** dispatch with nothing ticked (dev dry run). It should list only the migrations you know are
   waiting.

Two cautions:
- The CLI runs each file inside a transaction. A file with `CREATE INDEX CONCURRENTLY` (or anything else that can't
  run in one) still has to be pasted by hand, then recorded with `migration repair --status applied <number>`.
- This repo is public. The workflow never uploads a dump, and the database URLs live only in the environments'
  secrets, which a pull request from a fork can't read.
