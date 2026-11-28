import { createHash } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { pool } from "../db/pool.ts";
import { HttpError } from "../http-error.ts";
import { requireAuth } from "../middleware/require-auth.ts";

export const schedulingRouter = Router();

const scheduleSchema = z.object({
  senderId: z.string().uuid(),
  subject: z.string().trim().min(1).max(255),
  body: z.string().min(1).max(100_000),
  recipients: z.array(z.string().trim().email().max(320)).min(1).max(10_000),
  startAt: z.string().datetime({ offset: true }),
  delayBetweenEmailsMs: z.number().int().min(0).max(3_600_000),
  hourlyLimit: z.number().int().min(1).max(10_000),
  idempotencyKey: z.string().uuid(),
});

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505"
  );
}

schedulingRouter.post("/email-batches", requireAuth, async (request, response) => {
  const parsed = scheduleSchema.safeParse(request.body);
  if (!parsed.success) {
    throw new HttpError(400, "Invalid email batch request");
  }

  const userId = request.session.userId;
  if (!userId) {
    throw new HttpError(401, "Authentication required");
  }

  const input = parsed.data;
  const recipients = [...new Set(input.recipients.map((email) => email.toLowerCase()))];
  const startAt = new Date(input.startAt);
  const requestHash = createHash("sha256")
    .update(
      JSON.stringify({
        ...input,
        recipients,
        startAt: startAt.toISOString(),
      }),
    )
    .digest("hex");

  const client = await pool.connect();
  let committed = false;

  try {
    await client.query("BEGIN");

    const sender = await client.query(
      "SELECT id FROM senders WHERE id = $1 AND user_id = $2",
      [input.senderId, userId],
    );
    if (sender.rowCount === 0) {
      throw new HttpError(404, "Sender not found");
    }

    const batch = await client.query<{ id: string }>(
      `INSERT INTO email_batches (
         user_id, sender_id, subject, body, start_at,
         delay_between_emails_ms, hourly_limit, idempotency_key, request_hash
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (user_id, idempotency_key) DO NOTHING
       RETURNING id`,
      [
        userId,
        input.senderId,
        input.subject,
        input.body,
        startAt,
        input.delayBetweenEmailsMs,
        input.hourlyLimit,
        input.idempotencyKey,
        requestHash,
      ],
    );

    if (batch.rowCount === 0) {
      const existing = await client.query<{ id: string; request_hash: string }>(
        `SELECT id, request_hash FROM email_batches
         WHERE user_id = $1 AND idempotency_key = $2`,
        [userId, input.idempotencyKey],
      );
      await client.query("COMMIT");
      committed = true;

      if (!existing.rows[0] || existing.rows[0].request_hash !== requestHash) {
        throw new HttpError(409, "Idempotency key was already used for another request");
      }

      const count = await pool.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM email_jobs WHERE batch_id = $1",
        [existing.rows[0].id],
      );

      response.status(200).json({
        batchId: existing.rows[0].id,
        emailCount: count.rows[0].count,
        duplicateRecipientsRemoved: input.recipients.length - recipients.length,
        reused: true,
      });
      return;
    }

    const batchId = batch.rows[0].id;
    const jobs = await client.query(
      `INSERT INTO email_jobs (
         batch_id, user_id, sender_id, recipient_email, subject, body,
         idempotency_key, scheduled_at, sequence_number
       )
       SELECT $1, $2, $3, lower(recipient), $4, $5,
              $6 || ':' || recipient_order::text, $7, recipient_order
       FROM unnest($8::text[]) WITH ORDINALITY AS input(recipient, recipient_order)
       RETURNING id`,
      [
        batchId,
        userId,
        input.senderId,
        input.subject,
        input.body,
        input.idempotencyKey,
        startAt,
        recipients,
      ],
    );

    await client.query(
      `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, payload)
       SELECT 'email_job', id, 'email.scheduled',
              jsonb_build_object('emailJobId', id)
       FROM email_jobs
       WHERE batch_id = $1`,
      [batchId],
    );
    await client.query(
      `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, payload)
       SELECT 'email_job', id, 'email.index',
              jsonb_build_object('emailJobId', id)
       FROM email_jobs
       WHERE batch_id = $1`,
      [batchId],
    );

    await client.query("COMMIT");
    committed = true;

    response.status(201).json({
      batchId,
      emailCount: jobs.rowCount,
      duplicateRecipientsRemoved: input.recipients.length - recipients.length,
      reused: false,
    });
  } catch (error) {
    if (!committed) {
      await client.query("ROLLBACK");
    }

    if (isUniqueViolation(error)) {
      throw new HttpError(409, "A duplicate email job already exists");
    }
    throw error;
  } finally {
    client.release();
  }
});
