import { Router } from "express";
import { z } from "zod";
import { pool } from "../db/pool.ts";
import { HttpError } from "../http-error.ts";
import { requireAuth } from "../middleware/require-auth.ts";
import { decryptToken } from "../security/token-encryption.ts";
import {
  emailSearchIndex,
  ensureEmailSearchIndex,
  getElasticClient,
  type EmailSearchDocument,
} from "../search/elasticsearch.ts";
import { schedulingRouter } from "./scheduling.ts";

export const apiRouter = Router();

const senderSchema = z
  .object({
    email: z.string().trim().email().max(320),
    displayName: z.string().trim().max(100).optional(),
  })
  .strict();

apiRouter.get("/senders", requireAuth, async (request, response) => {
  const result = await pool.query(
    `SELECT id, email, display_name AS "displayName", created_at AS "createdAt"
     FROM senders
     WHERE user_id = $1
     ORDER BY created_at`,
    [request.session.userId],
  );

  response.json({ senders: result.rows });
});

apiRouter.post("/senders", requireAuth, async (request, response) => {
  const parsed = senderSchema.safeParse(request.body);
  if (!parsed.success || !request.session.userId) {
    throw new HttpError(400, "Invalid sender details");
  }
  const email = parsed.data.email.toLowerCase();
  const displayName = parsed.data.displayName || null;

  try {
    const result = await pool.query(
      `INSERT INTO senders (user_id, email, display_name)
       VALUES ($1, $2, $3)
       ON CONFLICT DO NOTHING
       RETURNING id, email, display_name AS "displayName", created_at AS "createdAt"`,
      [request.session.userId, email, displayName || null],
    );
    if (result.rows[0]) {
      response.status(201).json({ sender: result.rows[0] });
      return;
    }

    const existing = await pool.query(
      `SELECT id, email, display_name AS "displayName", created_at AS "createdAt"
       FROM senders
       WHERE user_id = $1 AND lower(email) = $2`,
      [request.session.userId, email],
    );
    if (!existing.rows[0]) {
      throw new HttpError(409, "Sender could not be created");
    }
    response.json({ sender: existing.rows[0] });
  } catch (error) {
    if (error instanceof HttpError) {
      throw error;
    }
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "23505"
    ) {
      throw new HttpError(409, "This sender address already exists");
    }
    throw error;
  }
});

apiRouter.get("/slack", requireAuth, async (request, response) => {
  const result = await pool.query<{
    teamName: string | null;
    connectedAt: Date;
  }>(
    `SELECT team_name AS "teamName", connected_at AS "connectedAt"
     FROM slack_connections
     WHERE user_id = $1 AND revoked_at IS NULL`,
    [request.session.userId],
  );
  const connection = result.rows[0];
  response.json({
    connected: Boolean(connection),
    teamName: connection?.teamName ?? null,
    connectedAt: connection?.connectedAt ?? null,
  });
});

apiRouter.post("/slack/disconnect", requireAuth, async (request, response) => {
  const userId = request.session.userId;
  if (!userId) {
    throw new HttpError(401, "Authentication required");
  }

  const result = await pool.query<{
    ciphertext: Buffer;
    iv: Buffer | null;
    authTag: Buffer | null;
  }>(
    `SELECT access_token_ciphertext AS ciphertext,
            access_token_iv AS iv, access_token_auth_tag AS "authTag"
     FROM slack_connections
     WHERE user_id = $1 AND revoked_at IS NULL`,
    [userId],
  );
  const connection = result.rows[0];

  if (connection?.iv && connection.authTag) {
    const token = decryptToken(
      connection.ciphertext,
      connection.iv,
      connection.authTag,
    );
    const slackResponse = await fetch("https://slack.com/api/auth.revoke", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    });
    const resultBody: unknown = await slackResponse.json();
    const revokeResult = z.object({ ok: z.boolean() }).passthrough().safeParse(resultBody);

    if (!slackResponse.ok || !revokeResult.success || !revokeResult.data.ok) {
      throw new HttpError(502, "Slack could not revoke the workspace connection");
    }
  }

  await pool.query(
    `UPDATE slack_connections SET revoked_at = now()
     WHERE user_id = $1 AND revoked_at IS NULL`,
    [userId],
  );
  response.status(204).end();
});

apiRouter.use(schedulingRouter);

apiRouter.get("/me", requireAuth, async (request, response) => {
  const result = await pool.query<{
    id: string;
    name: string;
    email: string;
    avatarUrl: string | null;
  }>(
    `SELECT id, name, email, avatar_url AS "avatarUrl"
     FROM users
     WHERE id = $1`,
    [request.session.userId],
  );

  const user = result.rows[0];
  if (!user) {
    throw new HttpError(401, "User session is no longer valid");
  }

  response.json({ user });
});

apiRouter.get("/emails/scheduled", requireAuth, async (request, response) => {
  const result = await pool.query(
    `SELECT id, recipient_email AS email, subject,
            left(body, 180) AS snippet,
            scheduled_at AS "scheduledAt", status
     FROM email_jobs
     WHERE user_id = $1 AND status IN ('scheduled', 'processing')
     ORDER BY scheduled_at ASC
     LIMIT 100`,
    [request.session.userId],
  );

  response.json({ emails: result.rows });
});

apiRouter.get("/emails/sent", requireAuth, async (request, response) => {
  const result = await pool.query(
    `SELECT id, recipient_email AS email, subject,
            left(body, 180) AS snippet, scheduled_at AS "scheduledAt",
            sent_at AS "sentAt", status
     FROM email_jobs
     WHERE user_id = $1 AND status IN ('sent', 'failed')
     ORDER BY COALESCE(sent_at, updated_at) DESC
     LIMIT 100`,
    [request.session.userId],
  );

  response.json({ emails: result.rows });
});

apiRouter.get("/emails/counts", requireAuth, async (request, response) => {
  const result = await pool.query<{
    scheduled: number;
    sent: number;
  }>(
    `SELECT
       count(*) FILTER (WHERE status IN ('scheduled', 'processing'))::int AS scheduled,
       count(*) FILTER (WHERE status IN ('sent', 'failed'))::int AS sent
     FROM email_jobs
     WHERE user_id = $1`,
    [request.session.userId],
  );
  response.json({ counts: result.rows[0] });
});

apiRouter.get("/emails/search", requireAuth, async (request, response) => {
  const query = typeof request.query.q === "string" ? request.query.q.trim() : "";
  const status =
    typeof request.query.status === "string" ? request.query.status : undefined;
  const limitValue =
    typeof request.query.limit === "string" ? Number(request.query.limit) : 25;

  if (
    query.length < 1 ||
    query.length > 200 ||
    (status !== undefined &&
      !["scheduled", "processing", "sent", "failed", "cancelled"].includes(status)) ||
    !Number.isInteger(limitValue) ||
    limitValue < 1 ||
    limitValue > 100
  ) {
    throw new HttpError(400, "Invalid email search parameters");
  }

  const userId = request.session.userId;
  if (!userId) {
    throw new HttpError(401, "Authentication required");
  }

  const client = getElasticClient();
  if (!client) {
    throw new HttpError(503, "Email search is not configured");
  }
  await ensureEmailSearchIndex(client);

  const filters = [
    { term: { userId } },
    ...(status ? [{ term: { status } }] : []),
  ];

  const result = await client.search<EmailSearchDocument>({
    index: emailSearchIndex,
    size: limitValue,
    query: {
      bool: {
        filter: filters,
        must: [
          {
            multi_match: {
              query,
              fields: ["recipientEmail", "subject^2"],
              type: "best_fields",
            },
          },
        ],
      },
    },
    sort: [{ _score: { order: "desc" } }, { scheduledAt: { order: "desc" } }],
  });

  const emails = result.hits.hits
    .map((hit) => hit._source)
    .filter((source): source is EmailSearchDocument => source !== undefined)
    .map(({ recipientEmail, ...email }) => ({ ...email, email: recipientEmail }));
  const total =
    typeof result.hits.total === "number"
      ? result.hits.total
      : result.hits.total?.value ?? 0;

  response.json({ emails, total });
});

apiRouter.get("/emails/:id", requireAuth, async (request, response) => {
  const emailId = z.string().uuid().safeParse(request.params.id);
  const userId = request.session.userId;
  if (!emailId.success) {
    throw new HttpError(400, "Invalid email ID");
  }
  if (!userId) {
    throw new HttpError(401, "Authentication required");
  }

  const result = await pool.query(
    `SELECT j.id, j.recipient_email AS email, j.subject, j.body, j.status,
            j.scheduled_at AS "scheduledAt", j.sent_at AS "sentAt",
            COALESCE(s.display_name, s.email) AS "senderName",
            s.email AS "senderEmail"
     FROM email_jobs AS j
     JOIN senders AS s ON s.id = j.sender_id
     WHERE j.id = $1 AND j.user_id = $2`,
    [emailId.data, userId],
  );
  const email = result.rows[0];
  if (!email) {
    throw new HttpError(404, "Email not found");
  }
  response.json({ email });
});
