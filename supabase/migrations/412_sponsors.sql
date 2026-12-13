-- 412: sponsors — Roi 12.12 item 18 (חסויות). A sponsor card on the club home (placement 'home') and on
-- one event's page (placement 'event' + event_id). Read by GET /api/sponsors?placement=home|event&eventId=
-- (member, flag `native_sponsors`, default off). No write route yet: staff add rows in the SQL editor.
-- Not the member perks (club_perks, /api/perks): a sponsor names who backs the club or the event.
--
-- Only rows inside their window are served (active_from / active_until, Israel calendar dates, both
-- optional and inclusive), in sort_order then created_at. logo_url and link must be https.
--
-- Service role only: RLS on, no policies. Paste in the Supabase SQL editor. Idempotent.
-- Before it is applied the route answers 200 { sponsors: [] } (no card).

CREATE TABLE IF NOT EXISTS sponsors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  tagline TEXT CHECK (tagline IS NULL OR char_length(tagline) <= 200),
  logo_url TEXT CHECK (logo_url IS NULL OR logo_url ~ '^https://'),
  link TEXT CHECK (link IS NULL OR link ~ '^https://'),
  placement TEXT NOT NULL CHECK (placement IN ('home', 'event')),
  event_id UUID REFERENCES events(id) ON DELETE CASCADE,
  active_from DATE,
  active_until DATE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_by UUID REFERENCES athletes(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((placement = 'event') = (event_id IS NOT NULL)),
  CHECK (active_from IS NULL OR active_until IS NULL OR active_from <= active_until)
);

CREATE INDEX IF NOT EXISTS sponsors_placement_idx ON sponsors (placement, event_id, sort_order);

ALTER TABLE sponsors ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON sponsors FROM anon, authenticated;
GRANT ALL ON sponsors TO service_role;
