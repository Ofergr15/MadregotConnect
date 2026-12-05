-- 353: private coach notes per athlete (task 190).
--
-- Staff-only free text about a runner ("knee history, prefers mornings"). Read and written
-- ONLY by /api/coach/athlete/{id}/notes (scoped staff: the same scope as the runner's pain
-- reports). Never in a member response — not the runner's own, not a teammate's; the
-- coachNotesPrivacy test fails if any other route reads this table.
-- Soft delete (deleted_at) so a removed note can be recovered by hand.
--
-- One key to athletes (athlete_id); author_id carries no FK (schemaEmbedAmbiguity.test.ts).
-- Paste by hand. Idempotent.

CREATE TABLE IF NOT EXISTS athlete_coach_notes (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  athlete_id  UUID NOT NULL REFERENCES athletes(id) ON DELETE CASCADE,
  author_id   UUID,
  body        TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  edited_at   TIMESTAMPTZ,
  deleted_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS athlete_coach_notes_athlete_idx ON athlete_coach_notes (athlete_id, created_at DESC) WHERE deleted_at IS NULL;

ALTER TABLE athlete_coach_notes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE athlete_coach_notes FROM anon, authenticated;
GRANT ALL ON TABLE athlete_coach_notes TO service_role;
