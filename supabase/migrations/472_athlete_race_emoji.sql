-- 472: the emoji a runner gives a race of their own; it stands beside the race's name in the app and on the Home Screen widget
-- (switch native_next_race, default off). Until this is pasted a race is saved and read without it.
-- One nullable column and a length check, no key. Paste by hand in the Supabase SQL editor. Idempotent; safe to paste twice.

ALTER TABLE athlete_races ADD COLUMN IF NOT EXISTS emoji TEXT CHECK (emoji IS NULL OR char_length(emoji) BETWEEN 1 AND 32);
