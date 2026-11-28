import { z } from "zod";
import { pool } from "../db/pool.ts";
import { decryptToken } from "../security/token-encryption.ts";

const slackPostResponseSchema = z
  .object({
    ok: z.boolean(),
    error: z.string().optional(),
  })
  .passthrough();

type PendingNotification = {
  id: string;
  attempts: number;
  senderEmail: string;
  senderName: string | null;
  channelId: string | null;
  ciphertext: Buffer | null;
  iv: Buffer | null;
  authTag: Buffer | null;
};

class SlackNotificationError extends Error {
  public readonly retryAfterSeconds?: number;

  constructor(message: string, retryAfterSeconds?: number) {
    super(message);
    this.name = "SlackNotificationError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

async function updateNotificationFailure(
  client: import("pg").PoolClient,
  notification: PendingNotification,
  error: unknown,
  retryAfterSeconds?: number,
): Promise<void> {
  const attempts = notification.attempts + 1;
  const status = attempts >= 5 ? "failed" : "pending";
  const delaySeconds =
    retryAfterSeconds ?? Math.min(300, 2 ** attempts);
  const safeError =
    error instanceof SlackNotificationError
      ? error.message
      : "Slack notification request failed";

  await client.query(
    `UPDATE rate_limit_events
     SET status = $2, attempts = $3,
         available_at = now() + ($4::int * interval '1 second'),
         last_error = $5
     WHERE id = $1`,
    [notification.id, status, attempts, delaySeconds, safeError],
  );
}

export async function processNextSlackNotification(): Promise<boolean> {
  const client = await pool.connect();
  let transactionOpen = false;

  try {
    await client.query("BEGIN");
    transactionOpen = true;

    const result = await client.query<PendingNotification>(
      `SELECT e.id, e.attempts,
              s.email AS "senderEmail", s.display_name AS "senderName",
              c.channel_id AS "channelId",
              c.access_token_ciphertext AS ciphertext,
              c.access_token_iv AS iv,
              c.access_token_auth_tag AS "authTag"
       FROM rate_limit_events e
       JOIN senders s ON s.id = e.sender_id
       LEFT JOIN slack_connections c
         ON c.user_id = e.user_id AND c.revoked_at IS NULL
       WHERE e.status = 'pending' AND e.available_at <= now()
       ORDER BY e.available_at, e.created_at
       FOR UPDATE OF e SKIP LOCKED
       LIMIT 1`,
    );
    const notification = result.rows[0];

    if (!notification) {
      await client.query("COMMIT");
      transactionOpen = false;
      return false;
    }

    if (
      !notification.channelId ||
      !notification.ciphertext ||
      !notification.iv ||
      !notification.authTag
    ) {
      await client.query(
        `UPDATE rate_limit_events
         SET status = 'skipped', last_error = 'Slack is not connected'
         WHERE id = $1`,
        [notification.id],
      );
      await client.query("COMMIT");
      transactionOpen = false;
      return true;
    }

    let token: string;
    try {
      token = decryptToken(
        notification.ciphertext,
        notification.iv,
        notification.authTag,
      );
    } catch {
      await client.query(
        `UPDATE rate_limit_events
         SET status = 'failed', attempts = attempts + 1,
             last_error = 'Slack token could not be decrypted'
         WHERE id = $1`,
        [notification.id],
      );
      await client.query("COMMIT");
      transactionOpen = false;
      return true;
    }

    try {
      const response = await fetch("https://slack.com/api/chat.postMessage", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json; charset=utf-8",
        },
        body: JSON.stringify({
          channel: notification.channelId,
          client_msg_id: notification.id,
          text: `Hourly email limit reached for ${notification.senderName ? `${notification.senderName} ` : ""}(${notification.senderEmail}). Remaining emails are queued for the next available hour.`,
          mrkdwn: false,
          link_names: false,
        }),
        signal: AbortSignal.timeout(10_000),
      });

      const responseBody: unknown = await response.json();
      const parsedResponse = slackPostResponseSchema.safeParse(responseBody);
      if (!response.ok || !parsedResponse.success || !parsedResponse.data.ok) {
        const retryAfter = Number(response.headers.get("retry-after"));
        throw new SlackNotificationError(
          parsedResponse.success
            ? parsedResponse.data.error ?? "Slack rejected the notification"
            : "Slack returned an invalid response",
          response.status === 429 && Number.isFinite(retryAfter)
            ? Math.min(3600, Math.max(1, retryAfter))
            : undefined,
        );
      }

      await client.query(
        `UPDATE rate_limit_events
         SET status = 'sent', attempts = attempts + 1,
             sent_at = now(), last_error = NULL
         WHERE id = $1`,
        [notification.id],
      );
      await client.query("COMMIT");
      transactionOpen = false;
      return true;
    } catch (error) {
      const retryAfter =
        error instanceof SlackNotificationError
          ? error.retryAfterSeconds
          : undefined;
      await updateNotificationFailure(
        client,
        notification,
        error,
        retryAfter,
      );
      await client.query("COMMIT");
      transactionOpen = false;
      return true;
    }
  } catch (error) {
    if (transactionOpen) {
      await client.query("ROLLBACK");
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function runSlackNotifier(signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    try {
      const processed = await processNextSlackNotification();
      if (!processed) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    } catch {
      console.error("Slack notification dispatcher failed; it will retry");
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}
