ALTER TABLE email_jobs ADD COLUMN sequence_number INTEGER;

WITH ranked_jobs AS (
  SELECT id,
         row_number() OVER (
           PARTITION BY batch_id
           ORDER BY created_at, id
         )::INTEGER AS sequence_number
  FROM email_jobs
)
UPDATE email_jobs AS jobs
SET sequence_number = ranked_jobs.sequence_number
FROM ranked_jobs
WHERE jobs.id = ranked_jobs.id;

ALTER TABLE email_jobs
  ALTER COLUMN sequence_number SET NOT NULL,
  ADD CONSTRAINT email_jobs_batch_sequence_unique
    UNIQUE (batch_id, sequence_number);
