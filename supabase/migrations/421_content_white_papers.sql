-- 421: white papers in the "מקצועי" tab (owner item 21) — summaries (PDF) and posters (image).
-- Extends content_items (407) instead of a new table: a white paper is a `content` item with
-- category 'white_paper' and one attached file. Written by POST /api/pro/white-papers (staff only),
-- read by GET /api/pro/white-papers (members, flag `pro_white_papers`, default off) through a
-- short-lived signed link; the file itself sits in the PRIVATE bucket `content-files`.
--
-- category: NULL for every existing row (nothing changes for them). file_mime: the stored type —
-- a poster is re-encoded to WebP on upload (EXIF stripped), a summary stays a PDF.
--
-- Service role only, as 407: RLS stays on with no policies; the bucket is private with no
-- storage.objects policy (reads are createSignedUrl on the service role, docs/storage-paths.md).
-- Idempotent. NOT APPLIED — paste in the Supabase SQL editor after the PR merges. Before it the
-- white-paper routes answer 503 { code: 'unavailable' } (POST) / { available: false } (GET).

ALTER TABLE content_items ADD COLUMN IF NOT EXISTS category TEXT;
ALTER TABLE content_items ADD COLUMN IF NOT EXISTS file_path TEXT;
ALTER TABLE content_items ADD COLUMN IF NOT EXISTS file_mime TEXT;
ALTER TABLE content_items ADD COLUMN IF NOT EXISTS file_bytes INTEGER;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'content_items_category_check') THEN
    ALTER TABLE content_items ADD CONSTRAINT content_items_category_check
      CHECK (category IS NULL OR category IN ('white_paper'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'content_items_file_mime_check') THEN
    ALTER TABLE content_items ADD CONSTRAINT content_items_file_mime_check
      CHECK (file_mime IS NULL OR file_mime IN ('application/pdf', 'image/webp'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'content_items_file_bytes_check') THEN
    ALTER TABLE content_items ADD CONSTRAINT content_items_file_bytes_check
      CHECK (file_bytes IS NULL OR (file_bytes > 0 AND file_bytes <= 15728640));
  END IF;
  -- A file has its type, and a white paper always has a file.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'content_items_file_shape_check') THEN
    ALTER TABLE content_items ADD CONSTRAINT content_items_file_shape_check
      CHECK ((file_path IS NULL) = (file_mime IS NULL) AND (category IS DISTINCT FROM 'white_paper' OR file_path IS NOT NULL));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS content_items_category_idx ON content_items (category, created_at DESC);

-- Private: no public URL, no storage.objects policy. Only the service role reads and writes it.
INSERT INTO storage.buckets (id, name, public)
VALUES ('content-files', 'content-files', false)
ON CONFLICT (id) DO NOTHING;
