INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, payload)
SELECT 'email_job', jobs.id, 'email.index',
       jsonb_build_object('emailJobId', jobs.id)
FROM email_jobs AS jobs
WHERE NOT EXISTS (
  SELECT 1
  FROM outbox_events AS events
  WHERE events.aggregate_type = 'email_job'
    AND events.aggregate_id = jobs.id
    AND events.event_type = 'email.index'
);
