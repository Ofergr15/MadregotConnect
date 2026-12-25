#!/usr/bin/env bash
# preflight.sh <dev|prod>: read-only checks before `supabase db push` in .github/workflows/migrations.yml.
# Needs DB_URL (session pooler, port 5432) in the environment. Writes nothing to the database.
#  1. Every file in supabase/migrations is NNN_name.sql and no number repeats (docs/migrations.md).
#  2. The database has the CLI's history table with rows in it. Without them, `db push` would try to apply all
#     272+ files: that is the one-time baseline in docs/migrations.md, done by hand, never here.
#  3. Lists what `db push` would apply and stops when it is more than MAX_PENDING files (default 5): a long list
#     means the baseline is wrong, not that five weeks of work are waiting.
set -euo pipefail
TARGET="${1:?usage: preflight.sh <dev|prod>}"
: "${DB_URL:?DB_URL is not set (a secret of the GitHub environment)}"
MAX_PENDING="${MAX_PENDING:-5}"
DIR=supabase/migrations

bad=$(ls "$DIR" | grep -vE '^[0-9]{3}_[a-z0-9_]+\.sql$' || true)
dup=$(ls "$DIR" | grep -oE '^[0-9]{3}' | sort | uniq -d || true)
[[ -z "$bad" ]] || { echo "::error::file names that are not NNN_name.sql: $bad"; exit 1; }
[[ -z "$dup" ]] || { echo "::error::migration numbers used twice: $dup"; exit 1; }

rows=$(psql "$DB_URL" -Atqc "SELECT count(*) FROM supabase_migrations.schema_migrations" 2>/dev/null || echo none)
if [[ "$rows" == none || "$rows" == 0 ]]; then
  echo "::error::$TARGET has no migration history (supabase_migrations.schema_migrations is missing or empty). Do the one-time baseline in docs/migrations.md first."
  exit 1
fi
last=$(psql "$DB_URL" -Atqc "SELECT max(version) FROM supabase_migrations.schema_migrations")
echo "$TARGET history: $rows migrations recorded, newest $last"

mapfile -t local_versions < <(ls "$DIR" | grep -oE '^[0-9]{3}' | sort)
mapfile -t done_versions < <(psql "$DB_URL" -Atqc "SELECT version FROM supabase_migrations.schema_migrations ORDER BY version")
pending=$(comm -23 <(printf '%s\n' "${local_versions[@]}") <(printf '%s\n' "${done_versions[@]}"))
count=$(printf '%s' "$pending" | grep -c . || true)
{
  echo "### Migrations not yet recorded on $TARGET: $count"
  for v in $pending; do echo "- \`$(ls "$DIR" | grep "^${v}_")\`"; done
} | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
if (( count > MAX_PENDING )); then
  echo "::error::$count migrations would be applied on $TARGET (limit $MAX_PENDING). Check the baseline, or dispatch with a higher max_pending."
  exit 1
fi
echo "pending=$count" >> "${GITHUB_OUTPUT:-/dev/null}"
