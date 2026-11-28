import type { Queue } from "bullmq";
import type { Redis } from "ioredis";
import { pool } from "../db/pool.ts";
import type { EmailQueueData } from "./email-queue.ts";
import { reserveSendTime } from "./rate-limiter.ts";

const maxBullMqDelayMs = 2_000_000_000;

type PendingEmail = {
  outboxId: string;
  emailJobId: string;
  senderId: string;
  batchId: string;
  userId: string;
  senderEmail: string;
  scheduledAt: Date;
  sequenceNumber: number;
  delayBetweenEmailsMs: number;
  batchHourlyLimit: number;
  status: string;
};

function readPositiveInteger(name: string, defaultValue: number): number {
  const parsed = Number(process.env[name] ?? defaultValue);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
}

export async function dispatchNextEmail(
  queue: Queue<EmailQueueData>,
  redis: Redis,
): Promise<boolean> {
  const client = await pool.connect();
  let transactionOpen = false;

  try {
    await client.query("BEGIN");
    transactionOpen = true;

    const result = await client.query<PendingEmail>(
      `SELECT o.id AS "outboxId", j.id AS "emailJobId",
              j.sender_id AS "senderId", j.batch_id AS "batchId",
              j.user_id AS "userId", s.email AS "senderEmail",
              j.scheduled_at AS "scheduledAt", j.status,
              j.sequence_number AS "sequenceNumber",
              b.delay_between_emails_ms AS "delayBetweenEmailsMs",
              b.hourly_limit AS "batchHourlyLimit"
       FROM outbox_events o
       JOIN email_jobs j ON o.aggregate_type = 'email_job'
                        AND o.aggregate_id = j.id
       JOIN email_batches b ON j.batch_id = b.id
       JOIN senders s ON s.id = j.sender_id
       WHERE o.event_type = 'email.scheduled'
         AND o.processed_at IS NULL
         AND o.available_at <= now()
       ORDER BY j.scheduled_at, j.created_at, j.batch_id, j.sequence_number, o.id
       FOR UPDATE OF o SKIP LOCKED
       LIMIT 1`,
    );

    const email = result.rows[0];
    if (!email) {
      await client.query("COMMIT");
      transactionOpen = false;
      return false;
    }

    if (email.status !== "scheduled") {
      await client.query(
        "UPDATE outbox_events SET processed_at = now() WHERE id = $1",
        [email.outboxId],
      );
      await client.query("COMMIT");
      transactionOpen = false;
      return true;
    }

    const senderHourlyLimit = readPositiveInteger(
      "MAX_EMAILS_PER_HOUR_PER_SENDER",
      200,
    );
    const minSendIntervalMs = readPositiveInteger("MIN_SEND_INTERVAL_MS", 2000);
    const reservation = await reserveSendTime(redis, {
      senderId: email.senderId,
      batchId: email.batchId,
      emailJobId: email.emailJobId,
      requestedAt: email.scheduledAt.getTime(),
      delayBetweenEmailsMs: Math.max(
        email.delayBetweenEmailsMs,
        minSendIntervalMs,
      ),
      senderHourlyLimit,
      batchHourlyLimit: email.batchHourlyLimit,
    });

    if (reservation.senderLimitWindowStart !== null) {
      await client.query(
        `INSERT INTO rate_limit_events (sender_id, user_id, window_start)
         SELECT $1, $2, to_timestamp($3::double precision / 1000)
         WHERE EXISTS (
           SELECT 1 FROM slack_connections
           WHERE user_id = $2 AND revoked_at IS NULL
         )
         ON CONFLICT (sender_id, window_start) DO NOTHING`,
        [
          email.senderId,
          email.userId,
          reservation.senderLimitWindowStart,
        ],
      );
    }

    const delay = reservation.sendAt - Date.now();
    if (delay > maxBullMqDelayMs) {
      await client.query(
        `UPDATE outbox_events
         SET available_at = $1
         WHERE id = $2`,
        [
          new Date(reservation.sendAt - maxBullMqDelayMs + 1000),
          email.outboxId,
        ],
      );
      await client.query("COMMIT");
      transactionOpen = false;
      return true;
    }

    try {
      await queue.add(
        "send-email",
        { emailJobId: email.emailJobId },
        {
          jobId: email.emailJobId,
          delay: Math.max(0, delay),
          attempts: 5,
          backoff: { type: "exponential", delay: 5000 },
          removeOnComplete: { age: 7 * 24 * 60 * 60, count: 10_000 },
          removeOnFail: { age: 30 * 24 * 60 * 60, count: 10_000 },
        },
      );
    } catch {
      await client.query(
        `UPDATE outbox_events
         SET attempts = attempts + 1,
             available_at = now() + interval '5 seconds',
             last_error = 'BullMQ enqueue failed'
         WHERE id = $1`,
        [email.outboxId],
      );
      await client.query("COMMIT");
      transactionOpen = false;
      console.error("BullMQ enqueue failed; the outbox event will be retried");
      return true;
    }

    await client.query(
      `UPDATE outbox_events
       SET processed_at = now(), last_error = NULL
       WHERE id = $1`,
      [email.outboxId],
    );
    await client.query("COMMIT");
    transactionOpen = false;
    return true;
  } catch (error) {
    if (transactionOpen) {
      await client.query("ROLLBACK");
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function runOutboxDispatcher(
  queue: Queue<EmailQueueData>,
  redis: Redis,
  signal: AbortSignal,
): Promise<void> {
  while (!signal.aborted) {
    try {
      const dispatched = await dispatchNextEmail(queue, redis);
      if (!dispatched) {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    } catch {
      console.error("Outbox dispatcher failed; it will retry");
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}
