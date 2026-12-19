-- rewrite-old-storage-links.sql — NOT RUN. Ofer pastes it in the Supabase SQL editor
-- (Frankfurt project) after reading it. Not a migration: it changes data only, once.
--
-- Why: after the Tokyo → Frankfurt move some rows still hold the full Tokyo storage
-- address. The Tokyo project no longer resolves, so those images are broken for every
-- member (reported 19.12 on the partnerships page: every partner tile shows its alt
-- text). The same objects exist in Frankfurt at the same bucket and path
-- (copy-storage.sh), so only the host changes.
--
-- The app already rewrites these links when it reads club_perks
-- (src/lib/move/storage-url.ts); this makes the stored data right as well.

-- 1. What still points at Tokyo, table by table (read-only; migration 133).
SELECT * FROM public.move_url_leftovers('njzldypndkicpsmdtyll.supabase.co');

-- 2. The partner photos: preview, then rewrite. Public object links only.
SELECT id, sponsor_name, image_url
  FROM public.club_perks
 WHERE image_url LIKE 'https://njzldypndkicpsmdtyll.supabase.co/storage/v1/object/public/%';

BEGIN;
UPDATE public.club_perks
   SET image_url = replace(image_url,
                           'https://njzldypndkicpsmdtyll.supabase.co/',
                           'https://zrrklhonqtzycayjdbor.supabase.co/')
 WHERE image_url LIKE 'https://njzldypndkicpsmdtyll.supabase.co/storage/v1/object/public/%';
-- Expect the same row count as the preview above, then:
COMMIT;

-- 3. Re-run step 1. Any other table it still lists needs the same UPDATE for its
--    column (public links only); a signed link (/object/sign/) cannot be rewritten
--    and has to be re-signed by the app.
