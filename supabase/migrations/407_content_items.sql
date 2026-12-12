-- 407: content items — Roi 12.12 item 12 (כלי תוכן לדן ולמנהל האקדמיה). One quick form for an event,
-- a Zoom link or a professional content item, with an audience: the whole club, the academy, or one pack.
-- Written by POST /api/content/items (staff + academy manager, flag `content_items`, default off),
-- read by GET on the same route. A club-wide event / zoom also gets an `events` row (event_id) so the
-- existing calendar shows it; academy- or pack-only ones stay here, out of the public calendar.
--
-- Service role only: RLS on, no policies. Paste in the Supabase SQL editor. Idempotent.
-- Before it is applied the route answers 503 { code: 'unavailable' }.

CREATE TABLE IF NOT EXISTS content_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind TEXT NOT NULL CHECK (kind IN ('event', 'zoom', 'content')),
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  body TEXT CHECK (body IS NULL OR char_length(body) <= 5000),
  date DATE,
  start_time TIME,
  link TEXT CHECK (link IS NULL OR link ~ '^https://'),
  audience TEXT NOT NULL CHECK (audience IN ('club', 'academy', 'pack')),
  pack_id UUID REFERENCES groups(id) ON DELETE CASCADE,
  event_id UUID REFERENCES events(id) ON DELETE SET NULL,
  created_by UUID REFERENCES athletes(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((audience = 'pack') = (pack_id IS NOT NULL)),
  CHECK (kind = 'content' OR date IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS content_items_audience_idx ON content_items (audience, pack_id, date);
CREATE INDEX IF NOT EXISTS content_items_created_idx ON content_items (created_at DESC);

ALTER TABLE content_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON content_items FROM anon, authenticated;
