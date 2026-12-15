-- 423: Patrick — the owner's CEO-agent console (Q-055).
--
-- Three tables, service-role only. The web app (admin-only owner routes) and the Mac
-- worker (bearer whose SHA-256 is a live row in patrick_worker_keys) both go through createServerClient(); no anon
-- or authenticated policy exists, so RLS denies every direct PostgREST read/write.
--
-- Content is operational: chat text between the owner and the Patrick agent, and
-- snapshots of the delivery queue / agent heartbeats / reports. No member PII and no
-- secrets belong here — the worker sends queue item ids/titles, not athlete data.

CREATE TABLE IF NOT EXISTS patrick_messages (
  id          BIGSERIAL PRIMARY KEY,
  ts          TIMESTAMPTZ NOT NULL DEFAULT now(),
  dir         TEXT NOT NULL CHECK (dir IN ('in', 'out')),
  kind        TEXT NOT NULL CHECK (kind IN ('text', 'question', 'answer', 'report')),
  body        TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  options     JSONB,
  def         TEXT,
  deadline    TIMESTAMPTZ,
  answer      TEXT,
  answered_at TIMESTAMPTZ,
  status      TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'claimed', 'answered')),
  created_by  UUID
);

CREATE INDEX IF NOT EXISTS patrick_messages_inbox_idx ON patrick_messages (dir, status, id);

CREATE TABLE IF NOT EXISTS patrick_snapshots (
  id      BIGSERIAL PRIMARY KEY,
  ts      TIMESTAMPTZ NOT NULL DEFAULT now(),
  kind    TEXT NOT NULL CHECK (kind IN ('queue', 'team', 'report')),
  payload JSONB NOT NULL
);

CREATE INDEX IF NOT EXISTS patrick_snapshots_kind_ts_idx ON patrick_snapshots (kind, ts DESC);

-- The Mac worker's key. Only the SHA-256 hex of the raw secret is stored; the raw
-- secret lives in ~/.patrick/worker-secret (mode 600) on the Mac. Insert with the line
-- scripts/patrick-keygen.mjs prints; revoke by setting revoked_at.
CREATE TABLE IF NOT EXISTS patrick_worker_keys (
  id         BIGSERIAL PRIMARY KEY,
  key_sha256 TEXT NOT NULL UNIQUE CHECK (key_sha256 ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ
);

ALTER TABLE patrick_worker_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE patrick_messages  ENABLE ROW LEVEL SECURITY;
ALTER TABLE patrick_snapshots ENABLE ROW LEVEL SECURITY;
-- Deliberately no policies: service role only.
