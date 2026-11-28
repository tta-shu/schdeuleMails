ALTER TABLE slack_connections
  ADD COLUMN access_token_iv BYTEA,
  ADD COLUMN access_token_auth_tag BYTEA,
  ADD COLUMN channel_id TEXT;

CREATE TABLE rate_limit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_id UUID NOT NULL REFERENCES senders (id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  window_start TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sent', 'skipped', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at TIMESTAMPTZ,
  last_error TEXT,
  UNIQUE (sender_id, window_start)
);

CREATE INDEX rate_limit_events_pending_idx
  ON rate_limit_events (available_at, created_at)
  WHERE status = 'pending';
