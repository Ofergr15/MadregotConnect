-- DRAFT, NOT RUN. The club's file library (item 136, switch `file_library`, default off). Not a numbered migration yet, so it is not in
-- expected-schema.json. Until it is run the page says "not set up yet". Read and written by lib/file-library, admins only.
-- Paste by hand in the Supabase SQL editor. Idempotent; safe to paste twice. Look at the project's own file size limit too.
--
-- No REFERENCES to athletes, on purpose: who uploaded a file must not stop or follow the deletion of a person.

CREATE TABLE IF NOT EXISTS file_library_items (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind         text NOT NULL CHECK (kind IN ('folder', 'file')),
  parent_id    uuid REFERENCES file_library_items(id),   -- null: the top
  name         text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  ext          text,                                     -- a file's type, by its ending; decided once
  size_bytes   bigint CHECK (size_bytes BETWEEN 0 AND 209715200),
  storage_path text UNIQUE,                              -- a random id in the bucket, never the name
  state        text NOT NULL DEFAULT 'ready' CHECK (state IN ('pending', 'ready', 'refused')),
  pinned       boolean NOT NULL DEFAULT false,           -- first in the list; not moved, not in the trash
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  trashed_at   timestamptz,                              -- a mark only: nothing is deleted for good
  trashed_by   uuid,
  CHECK (parent_id IS DISTINCT FROM id),
  CHECK ((kind = 'file') = (storage_path IS NOT NULL AND ext IS NOT NULL)),
  CHECK (kind = 'file' OR state = 'ready')
);
CREATE INDEX IF NOT EXISTS file_library_items_parent_idx ON file_library_items (parent_id);
CREATE INDEX IF NOT EXISTS file_library_items_trash_idx ON file_library_items (trashed_at) WHERE trashed_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS file_library_log (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  item_id    uuid NOT NULL REFERENCES file_library_items(id),
  action     text NOT NULL CHECK (action IN ('folder', 'upload', 'refused', 'rename', 'move', 'trash', 'restore')),
  by_athlete uuid,
  detail     jsonb,                                      -- the name or the folder before and after
  at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS file_library_log_idx ON file_library_log (item_id, at);

INSERT INTO file_library_items (id, kind, name, pinned)
VALUES ('f11e0000-0000-4000-8000-000000000001', 'folder', 'מותג', true)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE file_library_items ENABLE ROW LEVEL SECURITY;    -- no policies: service role only
ALTER TABLE file_library_log ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  REVOKE ALL ON TABLE file_library_items, file_library_log FROM anon, authenticated;
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT ALL ON TABLE file_library_items, file_library_log TO service_role;

-- Private: no storage.objects policy, so only signed links open a file. SVG, HTML and what is never drawn are stored as octet-stream.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('file-library', 'file-library', false, 209715200,
  ARRAY['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'application/pdf', 'video/mp4', 'video/quicktime', 'video/webm', 'application/octet-stream'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;
