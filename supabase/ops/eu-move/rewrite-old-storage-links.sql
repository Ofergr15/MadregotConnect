-- rewrite-old-storage-links.sql — NOT RUN. Ofer pastes it in the Supabase SQL editor
-- (the Frankfurt project) after reading it. Not a migration: it changes data only, once.
--
-- Why: after the Tokyo → Frankfurt move some rows still hold the full Tokyo storage
-- address. The Tokyo project no longer resolves, so those images are broken for every
-- member (reported 19.12 on the partnerships page: every partner tile shows its alt
-- text). The same objects exist in Frankfurt at the same bucket and path
-- (copy-storage.sh), so only the host changes.
--
-- The app already rewrites these links in every JSON response it sends
-- (src/lib/move/storage-url.ts, installed in instrumentation.ts); this makes the stored
-- data right too, which also covers what the server reads or fetches itself (push
-- notification images, links it hands to other services, server-rendered pages).
--
-- Only PUBLIC object links change (…/storage/v1/object/public/…). A signed link
-- (/object/sign/) carries a token from the old project and can't be rewritten: if
-- step 1 still lists one afterwards, that link has to be signed again by the app.

-- 1. What still points at Tokyo, column by column (read-only; migration 133).
SELECT * FROM public.move_url_leftovers('njzldypndkicpsmdtyll.supabase.co');

-- 2. Rewrite every text, varchar, json, jsonb and text[] column in the public schema
--    that holds the old public prefix. One transaction: read the NOTICE lines (one per
--    column, with the rows changed), compare with step 1, then COMMIT, or ROLLBACK.
BEGIN;
-- Row triggers fire on these UPDATEs (updated_at stamps and the like). To keep them
-- quiet, uncomment the next line; it needs the postgres role, which the SQL editor uses.
-- SET LOCAL session_replication_role = replica;
DO $$
DECLARE
  old_prefix constant text := 'https://njzldypndkicpsmdtyll.supabase.co/storage/v1/object/public/';
  new_prefix constant text := 'https://zrrklhonqtzycayjdbor.supabase.co/storage/v1/object/public/';
  r record;
  n bigint;
  expr text;
BEGIN
  FOR r IN
    SELECT c.table_name t, c.column_name cn, c.data_type dt, c.udt_name udt
      FROM information_schema.columns c
      JOIN information_schema.tables tb
        ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name AND tb.table_type = 'BASE TABLE'
     WHERE c.table_schema = 'public'
       AND (c.data_type IN ('text', 'character varying', 'json', 'jsonb')
            OR (c.data_type = 'ARRAY' AND c.udt_name IN ('_text', '_varchar')))
  LOOP
    expr := CASE
      WHEN r.dt IN ('text', 'character varying') THEN format('replace(%I, %L, %L)', r.cn, old_prefix, new_prefix)
      ELSE format('replace(%I::text, %L, %L)::%s', r.cn, old_prefix, new_prefix,
                  CASE WHEN r.dt <> 'ARRAY' THEN r.dt WHEN r.udt = '_text' THEN 'text[]' ELSE 'varchar[]' END)
    END;
    EXECUTE format('UPDATE public.%I SET %I = %s WHERE %I::text LIKE %L',
                   r.t, r.cn, expr, r.cn, '%' || old_prefix || '%');
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n > 0 THEN RAISE NOTICE '%.%: % rows', r.t, r.cn, n; END IF;
  END LOOP;
END $$;
-- Re-run step 1 here, inside the transaction: only signed links (/object/sign/) or
-- auth.users metadata should be left. Tested 19.12 on a scratch Postgres 16 with
-- text, varchar, json, jsonb and text[] columns. Then:
COMMIT;
