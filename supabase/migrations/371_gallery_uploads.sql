-- 371 — gallery: staff upload photos from the web into an album (task 221). Idempotent.
-- Paste by hand in the Supabase SQL editor. Until it is applied POST/GET /api/photos/uploads
-- answer 503 and the Drive gallery (albums, #289) is unchanged.
--
-- 1. PRIVATE bucket `gallery-uploads`: no public read, no policies. Written and read only by the
--    service role; members get 10-minute signed links from GET /api/photos/uploads after the
--    member check. Layout: <photoId>@640.webp, <photoId>@1080.webp — re-encoded by sharp, so no
--    EXIF/GPS survives; the camera original is never stored.
-- 2. gallery_photos — one row per uploaded photo and the album it belongs to. album_key uses the
--    album keys of /api/photos/albums: `week:<Sunday>` or `event:<eventId>`. Soft delete.
--    Service role only; one FK to athletes.

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('gallery-uploads', 'gallery-uploads', false, 5242880, ARRAY['image/webp'])
ON CONFLICT (id) DO UPDATE SET public = false;

CREATE TABLE IF NOT EXISTS gallery_photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  album_key text NOT NULL CHECK (album_key ~ '^(week|event):[A-Za-z0-9-]{1,64}$'),
  path_640 text NOT NULL,
  path_1080 text NOT NULL,
  width integer,
  height integer,
  uploaded_by uuid REFERENCES athletes(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX IF NOT EXISTS gallery_photos_album_idx ON gallery_photos (album_key, created_at, id) WHERE deleted_at IS NULL;
ALTER TABLE gallery_photos ENABLE ROW LEVEL SECURITY;  -- service role only

DO $$ BEGIN
  REVOKE ALL ON TABLE gallery_photos FROM anon, authenticated;
EXCEPTION WHEN undefined_object THEN NULL; END $$;
