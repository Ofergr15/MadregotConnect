-- 405: the day's extra wellness numbers, for a weekly summary in the style of Garmin's card.
-- Needs the owner's OK; NOT applied. Idempotent, nullable, no backfill.
--
-- sleep_score    — Garmin's 0-100 overall sleep score (dailySleepDTO.sleepScores.overall.value).
--                  The sweep already receives it; it stores it once this is pasted, and keeps
--                  working without it before then (lib/wellness/sweep.ts upsertWellnessRows).
-- steps, calories_total, stress_avg — not fetched by anything yet; see
--                  docs/wellness-weekly-summary-plan.md.
ALTER TABLE athlete_wellness ADD COLUMN IF NOT EXISTS sleep_score integer;
ALTER TABLE athlete_wellness ADD COLUMN IF NOT EXISTS steps integer;
ALTER TABLE athlete_wellness ADD COLUMN IF NOT EXISTS calories_total integer;
ALTER TABLE athlete_wellness ADD COLUMN IF NOT EXISTS stress_avg integer;
