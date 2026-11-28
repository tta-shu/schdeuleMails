ALTER TABLE email_batches
  ADD COLUMN idempotency_key TEXT,
  ADD COLUMN request_hash TEXT;

UPDATE email_batches
SET idempotency_key = 'legacy:' || id::text,
    request_hash = 'legacy'
WHERE idempotency_key IS NULL;

ALTER TABLE email_batches
  ALTER COLUMN idempotency_key SET NOT NULL,
  ALTER COLUMN request_hash SET NOT NULL;

CREATE UNIQUE INDEX email_batches_user_idempotency_unique
  ON email_batches (user_id, idempotency_key);
