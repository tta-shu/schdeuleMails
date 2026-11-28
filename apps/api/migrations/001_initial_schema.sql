CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  google_subject TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  avatar_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX users_email_unique ON users (lower(email));

CREATE TABLE senders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  email TEXT NOT NULL,
  display_name TEXT,
  provider TEXT NOT NULL DEFAULT 'ethereal',
  smtp_secret_ref TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, user_id)
);

CREATE UNIQUE INDEX senders_user_email_unique ON senders (user_id, lower(email));

CREATE TABLE email_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  sender_id UUID NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  start_at TIMESTAMPTZ NOT NULL,
  delay_between_emails_ms INTEGER NOT NULL CHECK (delay_between_emails_ms >= 0),
  hourly_limit INTEGER NOT NULL CHECK (hourly_limit > 0),
  status TEXT NOT NULL DEFAULT 'scheduled'
    CHECK (status IN ('scheduled', 'completed', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, user_id),
  FOREIGN KEY (sender_id, user_id) REFERENCES senders (id, user_id) ON DELETE RESTRICT
);

CREATE INDEX email_batches_user_created_idx ON email_batches (user_id, created_at DESC);

CREATE TABLE email_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  sender_id UUID NOT NULL,
  recipient_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  scheduled_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'scheduled'
    CHECK (status IN ('scheduled', 'processing', 'sent', 'failed', 'cancelled')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  provider_message_id TEXT,
  last_error TEXT,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, idempotency_key),
  FOREIGN KEY (batch_id, user_id) REFERENCES email_batches (id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (sender_id, user_id) REFERENCES senders (id, user_id) ON DELETE RESTRICT
);

CREATE INDEX email_jobs_user_status_schedule_idx
  ON email_jobs (user_id, status, scheduled_at);
CREATE INDEX email_jobs_sender_status_schedule_idx
  ON email_jobs (sender_id, status, scheduled_at);
CREATE INDEX email_jobs_recipient_idx ON email_jobs (user_id, lower(recipient_email));

CREATE TABLE email_attempts (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email_job_id UUID NOT NULL REFERENCES email_jobs (id) ON DELETE RESTRICT,
  attempt_number INTEGER NOT NULL CHECK (attempt_number > 0),
  status TEXT NOT NULL CHECK (status IN ('started', 'sent', 'failed', 'ambiguous')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  provider_message_id TEXT,
  error_message TEXT,
  UNIQUE (email_job_id, attempt_number),
  CHECK (finished_at IS NULL OR finished_at >= started_at)
);

CREATE INDEX email_attempts_job_started_idx
  ON email_attempts (email_job_id, started_at DESC);

CREATE TABLE slack_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES users (id) ON DELETE RESTRICT,
  team_id TEXT NOT NULL,
  team_name TEXT,
  access_token_ciphertext BYTEA NOT NULL,
  scopes TEXT[] NOT NULL DEFAULT '{}',
  connected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ
);

CREATE TABLE outbox_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  aggregate_type TEXT NOT NULL,
  aggregate_id UUID NOT NULL,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ,
  last_error TEXT
);

CREATE INDEX outbox_events_pending_idx
  ON outbox_events (available_at, id)
  WHERE processed_at IS NULL;
