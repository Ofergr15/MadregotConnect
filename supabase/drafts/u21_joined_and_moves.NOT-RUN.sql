-- DRAFT, NOT RUN. After supabase/drafts/u21_contact_requests.NOT-RUN.sql (owner, 1.1.2027): a U21 request can be marked "joined us"
-- (our trainee, with no account and no way into the app), and staff can move a waiting club or academy applicant to the U21 track.
-- Paste by hand in the Supabase SQL editor. Idempotent; safe to paste twice. No row changes.
--
-- Before it: the form, the list and its two older marks work as they did; "joined" and a move answer 503 `unavailable`.
-- The way back: put 'joined' rows back to 'open' and 'moved' requests back to 'pending', then the two older CHECKs.
BEGIN;

ALTER TABLE u21_contact_requests DROP CONSTRAINT IF EXISTS u21_contact_requests_status_check;
ALTER TABLE u21_contact_requests ADD CONSTRAINT u21_contact_requests_status_check
  CHECK (status IN ('open', 'contacted', 'joined', 'not_relevant'));

-- Whoever was moved by staff may have left no phone or no birth date on the form they filled. The U21 form itself still asks for both.
ALTER TABLE u21_contact_requests ALTER COLUMN phone DROP NOT NULL;
ALTER TABLE u21_contact_requests ALTER COLUMN birth_date DROP NOT NULL;

-- `signup:<id>` or `academy:<id>`: the form they came from, so that the move can be taken back. null: the U21 form.
ALTER TABLE u21_contact_requests ADD COLUMN IF NOT EXISTS moved_from text CHECK (moved_from ~ '^(signup|academy):[0-9a-f-]{36}$');
CREATE UNIQUE INDEX IF NOT EXISTS u21_contact_requests_moved_from_uidx ON u21_contact_requests (moved_from) WHERE moved_from IS NOT NULL;

-- 'moved': out of the club's waiting list. Approving asks for 'pending', so such a request cannot be let into the app.
ALTER TABLE signup_requests DROP CONSTRAINT IF EXISTS signup_requests_status_check;
ALTER TABLE signup_requests ADD CONSTRAINT signup_requests_status_check
  CHECK (status IN ('pending', 'approved', 'rejected', 'member', 'moved'));

NOTIFY pgrst, 'reload schema';
COMMIT;
