-- DRAFT, NOT RUN. The U21 track as manual contact only (switch `u21_contact_only`, default off). Not a numbered migration yet, so it is
-- not in expected-schema.json. Paste by hand in the Supabase SQL editor, before the switch goes on. Idempotent; safe to paste twice.
-- It depends on no other file and touches no other table: `u21_registrations` (the long form, with health answers) stays as it is.
--
-- One row is one request to be phoned. No link to `athletes`, no e-mail, no health answer, no consent mark, no name of a parent, and no
-- record of which staff member marked it.
--
-- KEPT UNTIL A PERSON ERASES IT. Nothing here deletes by itself: DELETE /api/u21/contact/requests/{id} erases one row (an admin), also after
-- the switch is off. How long to keep a request is the owner's decision, still open.
--
-- The way back: switch off, and then DROP TABLE u21_contact_requests; (it erases every request).
BEGIN;

CREATE TABLE IF NOT EXISTS u21_contact_requests (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name    text NOT NULL CHECK (char_length(full_name) BETWEEN 2 AND 80),
  phone        text NOT NULL CHECK (phone ~ '^(0[0-9]{8,9}|\+[0-9]{8,15})$'),
  birth_date   date NOT NULL,
  parent_phone text CHECK (parent_phone ~ '^(0[0-9]{8,9}|\+[0-9]{8,15})$'),   -- under 18 on the day it was sent; otherwise null
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'contacted', 'not_relevant')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  status_at    timestamptz                                                    -- when the status was last changed; null: never
);

-- The same details sent twice are one request while it waits. After it was handled, the same person may ask again.
CREATE UNIQUE INDEX IF NOT EXISTS u21_contact_requests_one_open_uidx
  ON u21_contact_requests (phone, birth_date, lower(full_name), coalesce(parent_phone, ''))
  WHERE status = 'open';
CREATE INDEX IF NOT EXISTS u21_contact_requests_status_idx ON u21_contact_requests (status, created_at);

ALTER TABLE u21_contact_requests ENABLE ROW LEVEL SECURITY;                    -- no policies: service role only
REVOKE ALL ON TABLE u21_contact_requests FROM anon, authenticated;
GRANT ALL ON TABLE u21_contact_requests TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
