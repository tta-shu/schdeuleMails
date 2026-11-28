import { Queue, UnrecoverableError, Worker } from "bullmq";
import nodemailer from "nodemailer";
import type { SendMailOptions, SentMessageInfo } from "nodemailer";
import type { PoolClient } from "pg";
import { pool } from "./db/pool.ts";
import { EMAIL_QUEUE_NAME } from "./queue/email-queue.ts";
import type { EmailQueueData } from "./queue/email-queue.ts";
import { runOutboxDispatcher } from "./queue/outbox-dispatcher.ts";
import { acquireSenderLock, releaseSenderLock } from "./queue/rate-limiter.ts";
import { createRedisConnection } from "./queue/redis.ts";
import { runSlackNotifier } from "./notifications/slack-notifier.ts";
import { getElasticClient, ensureEmailSearchIndex } from "./search/elasticsearch.ts";
import { runEmailIndexer } from "./search/email-indexer.ts";

const maxAttempts = 5;

type EmailRow = {
  id: string;
  batchId: string;
  senderId: string;
  recipient: string;
  subject: string;
  body: string;
  status: string;
  attemptCount: number;
  senderEmail: string;
  senderName: string | null;
};

type ClaimedEmail = EmailRow & {
  attemptNumber: number;
};

async function enqueueEmailIndexEvent(
  client: PoolClient,
  emailJobId: string,
): Promise<void> {
  await client.query(
    `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, payload)
     VALUES (
       'email_job',
       $1::uuid,
       'email.index',
       jsonb_build_object('emailJobId', $1::uuid)
     )`,
    [emailJobId],
  );
}

function readPositiveInteger(name: string, defaultValue: number): number {
  const parsed = Number(process.env[name] ?? defaultValue);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
}

function getSmtpTransport(concurrency: number) {
  const host = process.env.ETHEREAL_SMTP_HOST;
  const user = process.env.ETHEREAL_SMTP_USER;
  const password = process.env.ETHEREAL_SMTP_PASSWORD;
  const port = Number(process.env.ETHEREAL_SMTP_PORT ?? 587);

  if (!host || !user || !password || !Number.isInteger(port) || port <= 0) {
    throw new Error("Ethereal SMTP configuration is incomplete");
  }

  return nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass: password },
    pool: true,
    maxConnections: concurrency,
    connectionTimeout: 30_000,
    greetingTimeout: 30_000,
    socketTimeout: 60_000,
  });
}

async function claimEmail(emailJobId: string): Promise<ClaimedEmail | null> {
  const client = await pool.connect();
  let transactionOpen = false;

  try {
    await client.query("BEGIN");
    transactionOpen = true;

    const result = await client.query<EmailRow>(
      `SELECT j.id, j.batch_id AS "batchId", j.sender_id AS "senderId",
              j.recipient_email AS recipient, j.subject, j.body, j.status,
              j.attempt_count AS "attemptCount", s.email AS "senderEmail",
              s.display_name AS "senderName"
       FROM email_jobs j
       JOIN senders s ON s.id = j.sender_id
       WHERE j.id = $1
       FOR UPDATE OF j`,
      [emailJobId],
    );
    const email = result.rows[0];

    if (!email) {
      throw new Error("Scheduled email record was not found");
    }

    if (email.status === "processing") {
      const activeAttempt = await client.query<{ attempt_number: number }>(
        `SELECT attempt_number
         FROM email_attempts
         WHERE email_job_id = $1 AND status = 'started'
         ORDER BY attempt_number DESC
         LIMIT 1`,
        [emailJobId],
      );

      if (activeAttempt.rows[0]) {
        await client.query(
          `UPDATE email_attempts
           SET status = 'ambiguous', finished_at = now(),
               error_message = 'Worker stopped before recording the SMTP result'
           WHERE email_job_id = $1 AND attempt_number = $2`,
          [emailJobId, activeAttempt.rows[0].attempt_number],
        );
        await client.query(
          `UPDATE email_jobs
           SET status = 'failed',
               last_error = 'SMTP outcome is unknown; automatic retry was stopped to avoid a duplicate',
               updated_at = now()
           WHERE id = $1`,
          [emailJobId],
        );
        await enqueueEmailIndexEvent(client, emailJobId);
        await markBatchComplete(client, email.batchId);
        await client.query("COMMIT");
        transactionOpen = false;
        return null;
      }
    }

    if (email.status !== "scheduled") {
      await client.query("COMMIT");
      transactionOpen = false;
      return null;
    }

    const attemptNumber = email.attemptCount + 1;
    await client.query(
      `UPDATE email_jobs
       SET status = 'processing', attempt_count = $2, updated_at = now()
       WHERE id = $1`,
      [emailJobId, attemptNumber],
    );
    await client.query(
      `INSERT INTO email_attempts (email_job_id, attempt_number, status)
       VALUES ($1, $2, 'started')`,
      [emailJobId, attemptNumber],
    );
    await client.query("COMMIT");
    transactionOpen = false;

    return { ...email, attemptNumber };
  } catch (error) {
    if (transactionOpen) {
      await client.query("ROLLBACK");
    }
    throw error;
  } finally {
    client.release();
  }
}

async function markBatchComplete(client: import("pg").PoolClient, batchId: string) {
  await client.query(
    `UPDATE email_batches
     SET status = 'completed', updated_at = now()
     WHERE id = $1
       AND NOT EXISTS (
         SELECT 1 FROM email_jobs
         WHERE batch_id = $1 AND status IN ('scheduled', 'processing')
       )`,
    [batchId],
  );
}

async function recordSent(
  email: ClaimedEmail,
  message: SentMessageInfo,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE email_attempts
       SET status = 'sent', finished_at = now(), provider_message_id = $3
       WHERE email_job_id = $1 AND attempt_number = $2`,
      [email.id, email.attemptNumber, message.messageId ?? null],
    );
    await client.query(
      `UPDATE email_jobs
       SET status = 'sent', sent_at = now(), provider_message_id = $2,
           last_error = NULL, updated_at = now()
       WHERE id = $1`,
      [email.id, message.messageId ?? null],
    );
    await enqueueEmailIndexEvent(client, email.id);
    await markBatchComplete(client, email.batchId);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

function smtpResponseCode(error: unknown): number | undefined {
  if (
    typeof error === "object" &&
    error !== null &&
    "responseCode" in error &&
    typeof error.responseCode === "number"
  ) {
    return error.responseCode;
  }

  return undefined;
}

async function recordSendFailure(
  email: ClaimedEmail,
  responseCode: number | undefined,
): Promise<boolean> {
  const isTemporaryRejection =
    responseCode !== undefined && responseCode >= 400 && responseCode < 500;
  const canRetry = isTemporaryRejection && email.attemptNumber < maxAttempts;
  const outcomeIsAmbiguous = responseCode === undefined;
  const attemptStatus = outcomeIsAmbiguous ? "ambiguous" : "failed";
  const jobStatus = canRetry ? "scheduled" : "failed";
  const message = outcomeIsAmbiguous
    ? "SMTP outcome is unknown; automatic retry was stopped to avoid a duplicate"
    : `SMTP server returned response code ${responseCode}`;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE email_attempts
       SET status = $3, finished_at = now(), error_message = $4
       WHERE email_job_id = $1 AND attempt_number = $2`,
      [email.id, email.attemptNumber, attemptStatus, message],
    );
    await client.query(
      `UPDATE email_jobs
       SET status = $2, last_error = $3, updated_at = now()
       WHERE id = $1`,
      [email.id, jobStatus, message],
    );
    if (!canRetry) {
      await enqueueEmailIndexEvent(client, email.id);
    }
    if (!canRetry) {
      await markBatchComplete(client, email.batchId);
    }
    await client.query("COMMIT");
    return canRetry;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function processEmail(
  emailJobId: string,
  redis: ReturnType<typeof createRedisConnection>,
  transporter: ReturnType<typeof getSmtpTransport>,
): Promise<void> {
  const senderResult = await pool.query<{ sender_id: string; status: string }>(
    "SELECT sender_id, status FROM email_jobs WHERE id = $1",
    [emailJobId],
  );
  const sender = senderResult.rows[0];
  if (!sender) {
    throw new Error("Scheduled email record was not found");
  }
  if (sender.status !== "scheduled" && sender.status !== "processing") {
    return;
  }

  const lockToken = await acquireSenderLock(redis, sender.sender_id);
  try {
    const email = await claimEmail(emailJobId);
    if (!email) {
      return;
    }

    const messageOptions: SendMailOptions = {
      from: email.senderName
        ? { name: email.senderName, address: email.senderEmail }
        : email.senderEmail,
      to: email.recipient,
      subject: email.subject,
      text: email.body,
    };

    let message: SentMessageInfo;
    try {
      message = await transporter.sendMail(messageOptions);
    } catch (smtpError) {
      const responseCode = smtpResponseCode(smtpError);
      const retry = await recordSendFailure(email, responseCode);

      if (retry) {
        throw new Error("Temporary SMTP rejection; BullMQ will retry");
      }

      throw new UnrecoverableError(
        responseCode === undefined
          ? "SMTP outcome is unknown; automatic retry was stopped"
          : `SMTP delivery failed with response code ${responseCode}`,
      );
    }

    await recordSent(email, message);
  } finally {
    await releaseSenderLock(redis, sender.sender_id, lockToken);
  }
}

async function main(): Promise<void> {
  const concurrency = readPositiveInteger("WORKER_CONCURRENCY", 5);
  readPositiveInteger("MAX_EMAILS_PER_HOUR_PER_SENDER", 200);
  readPositiveInteger("MIN_SEND_INTERVAL_MS", 2000);
  const transporter = getSmtpTransport(concurrency);
  const elasticClient = getElasticClient();
  const queueConnection = createRedisConnection();
  const workerConnection = createRedisConnection();
  const rateRedis = createRedisConnection();
  const queue = new Queue<EmailQueueData>(
    EMAIL_QUEUE_NAME,
    { connection: queueConnection },
  );
  const worker = new Worker<EmailQueueData>(
    EMAIL_QUEUE_NAME,
    (job) => processEmail(job.data.emailJobId, rateRedis, transporter),
    {
      connection: workerConnection,
      concurrency,
    },
  );

  try {
    await Promise.all([
      pool.query("SELECT 1"),
      queue.waitUntilReady(),
      worker.waitUntilReady(),
      rateRedis.ping(),
    ]);
    if (elasticClient) {
      await ensureEmailSearchIndex(elasticClient);
    }
  } catch (error) {
    await worker.close();
    await queue.close();
    transporter.close();
    rateRedis.disconnect();
    workerConnection.disconnect();
    queueConnection.disconnect();
    await elasticClient?.close();
    await pool.end();
    throw error;
  }

  worker.on("error", (error) => {
    console.error("BullMQ worker error:", error.message);
  });
  worker.on("failed", (job, error) => {
    console.error(
      `BullMQ job failed: ${job?.id ?? "unknown"}: ${error.message}`,
    );
  });

  const controller = new AbortController();
  const dispatcher = runOutboxDispatcher(queue, rateRedis, controller.signal);
  const slackNotifier = runSlackNotifier(controller.signal);
  const emailIndexer = elasticClient
    ? runEmailIndexer(elasticClient, controller.signal)
    : Promise.resolve();
  if (!elasticClient) {
    console.warn("Elasticsearch is not configured; email indexing is paused");
  }
  let shuttingDown = false;

  const shutdown = () => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    controller.abort();

    void (async () => {
      await dispatcher;
      await slackNotifier;
      await emailIndexer;
      await worker.close();
      await queue.close();
      transporter.close();
      rateRedis.disconnect();
      workerConnection.disconnect();
      queueConnection.disconnect();
      await elasticClient?.close();
      await pool.end();
    })().catch(() => {
      console.error("Worker shutdown failed");
      process.exitCode = 1;
    });
  };

  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  console.info(`Email worker started with concurrency ${concurrency}`);
}

main().catch((error: unknown) => {
  console.error(
    "Email worker startup failed:",
    error instanceof Error ? error.message : String(error),
  );
  process.exitCode = 1;
});
