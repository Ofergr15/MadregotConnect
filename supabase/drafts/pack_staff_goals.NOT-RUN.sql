-- DRAFT, NOT RUN. What a pack or an academy level is for, for the staff alone (item 160, switch `packs_both`, default off).
-- Not a numbered migration yet, so it is not in expected-schema.json. Paste by hand in the Supabase SQL editor. Idempotent.
--
-- One row per change, never edited: the newest version is the goal, the rows before it say what it was, who wrote it and when.
-- So a goal cannot change without its record. The key makes two people who edit the same version at once one save and one "changed since".
-- `target_id` has no FK on purpose: it is a club pack (groups) or an academy level (academy_bands), and a table keyed to both athletes
-- and groups becomes a second athletes-groups embed path (see 145 and 326).
--
-- Without the table the server says that there is no place for the goal, and the app hides its row. The way back: DROP TABLE pack_staff_goals.
BEGIN;

CREATE TABLE IF NOT EXISTS pack_staff_goals (
  kind text NOT NULL CHECK (kind IN ('pack', 'level')),
  target_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  goal text CHECK (goal IS NULL OR char_length(goal) BETWEEN 1 AND 120),   -- null: taken off
  set_by uuid,                                                             -- athletes.id, no FK: see above
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, target_id, version)
);

ALTER TABLE pack_staff_goals ENABLE ROW LEVEL SECURITY;                    -- no policies: service role only
REVOKE ALL ON TABLE pack_staff_goals FROM anon, authenticated;
GRANT ALL ON TABLE pack_staff_goals TO service_role;

COMMIT;
