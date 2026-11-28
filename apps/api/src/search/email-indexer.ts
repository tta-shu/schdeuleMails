import type { Client } from "@elastic/elasticsearch";
import { pool } from "../db/pool.ts";
import {
  indexEmailDocument,
  type EmailSearchDocument,
} from "./elasticsearch.ts";

type PendingIndexEvent = {
  outboxId: string;
  emailJobId: string;
};

type EmailSearchRow = {
  id: string;
  userId: string;
  batchId: string;
  senderId: string;
  recipientEmail: string;
  subject: string;
  status: string;
  scheduledAt: Date;
  sentAt: Date | null;
  createdAt: Date;
};

export async function processNextEmailIndexEvent(
  client: Client,
): Promise<boolean> {
  const database = await pool.connect();
  let transactionOpen = false;

  try {
    await database.query("BEGIN");
    transactionOpen = true;

    const pending = await database.query<PendingIndexEvent>(
      `SELECT id AS "outboxId", aggregate_id AS "emailJobId"
       FROM outbox_events
       WHERE event_type = 'email.index'
         AND processed_at IS NULL
         AND available_at <= now()
       ORDER BY available_at, id
       FOR UPDATE SKIP LOCKED
       LIMIT 1`,
    );
    const event = pending.rows[0];

    if (!event) {
      await database.query("COMMIT");
      transactionOpen = false;
      return false;
    }

    const job = await database.query<EmailSearchRow>(
      `SELECT id, user_id AS "userId", batch_id AS "batchId",
              sender_id AS "senderId", recipient_email AS "recipientEmail",
              subject, status, scheduled_at AS "scheduledAt",
              sent_at AS "sentAt", created_at AS "createdAt"
       FROM email_jobs
       WHERE id = $1`,
      [event.emailJobId],
    );

    if (job.rows[0]) {
      const row = job.rows[0];
      const document: EmailSearchDocument = {
        ...row,
        scheduledAt: row.scheduledAt.toISOString(),
        sentAt: row.sentAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
      };

      try {
        await indexEmailDocument(client, document);
      } catch (error) {
        await database.query(
          `UPDATE outbox_events
           SET attempts = attempts + 1,
               available_at = now() + (
                 LEAST(3600, power(2, attempts + 1)) * interval '1 second'
               ),
               last_error = 'Elasticsearch indexing failed'
           WHERE id = $1`,
          [event.outboxId],
        );
        await database.query("COMMIT");
        transactionOpen = false;
        console.error(
          "Email index update failed; the event will be retried",
          error instanceof Error ? error.message : "Unknown error",
        );
        return true;
      }
    }

    await database.query(
      `UPDATE outbox_events
       SET processed_at = now(), last_error = NULL
       WHERE id = $1`,
      [event.outboxId],
    );
    await database.query("COMMIT");
    transactionOpen = false;
    return true;
  } catch (error) {
    if (transactionOpen) {
      await database.query("ROLLBACK");
    }
    throw error;
  } finally {
    database.release();
  }
}

export async function runEmailIndexer(
  client: Client,
  signal: AbortSignal,
): Promise<void> {
  while (!signal.aborted) {
    try {
      const processed = await processNextEmailIndexEvent(client);
      if (!processed) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    } catch (error) {
      console.error(
        "Elasticsearch indexer failed; it will retry",
        error instanceof Error ? error.message : "Unknown error",
      );
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}
