-- 413: season change — set 12.12 B item 5 (מעבר עונה, flag `native_season_change`, default off).
-- The next season the staff prepare, the runners' answer to "continuing in your pack?", and the
-- opening that moves the previous season to the archive. Read and written by
-- GET/POST /api/season/next(/answer) (members, JWT identity) and GET/PUT /api/admin/season/next +
-- POST /api/admin/season/next/open (staff). Contract docs/native-contracts/season-change.md.
--
-- Opening a season only flips `status`: no run, record, plan or pack row is touched or deleted.
-- "move" is a request the staff handle in מעברי דבוקות; nothing here changes athletes.group_id.
--
-- opened_by / created_by / season_answers.athlete_id carry no foreign key to athletes on purpose
-- (schemaEmbedAmbiguity.test.ts: a second path between athletes and seasons makes embeds ambiguous).
--
-- Service role only: RLS on, no policies. Paste in the Supabase SQL editor. Idempotent.
-- Before it is applied the GETs answer `season: null` and the POSTs 503 { code: 'unavailable' }.

CREATE TABLE IF NOT EXISTS seasons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  starts_on DATE NOT NULL,
  ends_on DATE CHECK (ends_on IS NULL OR ends_on >= starts_on),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'open', 'archived')),
  opened_at TIMESTAMPTZ,
  opened_by UUID,
  archived_at TIMESTAMPTZ,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((status = 'draft') = (opened_at IS NULL))
);

-- At most one draft and one open season at a time.
CREATE UNIQUE INDEX IF NOT EXISTS seasons_one_per_live_status ON seasons (status) WHERE status IN ('draft', 'open');
CREATE INDEX IF NOT EXISTS seasons_starts_idx ON seasons (starts_on DESC);

CREATE TABLE IF NOT EXISTS season_answers (
  season_id UUID NOT NULL REFERENCES seasons(id) ON DELETE CASCADE,
  athlete_id UUID NOT NULL,
  answer TEXT NOT NULL CHECK (answer IN ('continue', 'move')),
  answered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (season_id, athlete_id)
);

ALTER TABLE seasons ENABLE ROW LEVEL SECURITY;
ALTER TABLE season_answers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON seasons FROM anon, authenticated;
REVOKE ALL ON season_answers FROM anon, authenticated;
GRANT ALL ON seasons TO service_role;
GRANT ALL ON season_answers TO service_role;
