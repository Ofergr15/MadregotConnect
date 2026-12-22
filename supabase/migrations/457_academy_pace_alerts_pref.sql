-- 457: "beep on pace", the academy trainee's own answer (owner 22.12 07:50: "whoever trains
-- in the academy decides whether he wants the watch to beep or not").
--
--   athletes.pace_alerts_pref  true  = the watch gets a pace range on every rep and beeps out of it
--                              false = pace as info-only text, no pace.zone, no beep
--                              NULL  = not answered yet: the academy-wide setting decides, as before
--
-- Read by lib/academy/pace-alerts.ts (decidePaceTarget, the one rule every push path uses) and
-- written by POST /api/academy/me/pace-alerts (self only, academy trainees only). Club athletes
-- are never affected: decidePaceTarget is false for anyone not is_academy, whatever is stored.
--
-- Additive and safe to paste twice. Until it is pasted every read falls back to NULL (today's
-- behaviour) and the POST answers 409 migration-pending. NOT APPLIED: paste in the Supabase
-- SQL editor after the PR merges (the owner runs it).

ALTER TABLE athletes ADD COLUMN IF NOT EXISTS pace_alerts_pref BOOLEAN;

COMMENT ON COLUMN athletes.pace_alerts_pref IS
  'Academy trainee choice: watch beeps on pace per rep (true), info-only pace (false), NULL = not answered (academy setting decides).';
