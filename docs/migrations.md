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
