-- 470: bedtime and wake time per night (the native sleep screen). NOT applied; needs the owner's OK.
-- Idempotent, nullable, no backfill: nights fetched from now on carry them (older nights stay null).
-- Source: Garmin sleep-service dailySleepData -> dailySleepDTO.sleepStartTimestampLocal / sleepEndTimestampLocal
-- (ms, the athlete's wall clock read as UTC). Stored as 'timestamp without time zone' = that wall clock.
-- lib/wellness/sweep.ts and load-sleep keep working before this is pasted (missing-column fallback).
ALTER TABLE athlete_wellness ADD COLUMN IF NOT EXISTS sleep_start_local timestamp;
ALTER TABLE athlete_wellness ADD COLUMN IF NOT EXISTS sleep_end_local timestamp;
