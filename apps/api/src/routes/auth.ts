import { randomBytes } from "node:crypto";
import { Router, type Request } from "express";
import type { Session } from "express-session";
import { OAuth2Client } from "google-auth-library";
import { z } from "zod";
import { saveSession, stateMatches } from "../auth/session-utils.ts";
import { pool } from "../db/pool.ts";
import { HttpError } from "../http-error.ts";
import { requireAuth } from "../middleware/require-auth.ts";
import { hashPassword, verifyPassword } from "../security/password-hashing.ts";
import { encryptToken } from "../security/token-encryption.ts";

export const authRouter = Router();

const registerSchema = z
  .object({
    email: z.string().trim().email().max(320),
    password: z.string().min(12).max(128),
  })
  .strict();

const loginSchema = z
  .object({
    email: z.string().trim().email().max(320),
    password: z.string().min(1).max(128),
  })
  .strict();

const dummyPasswordHash = [
  "scrypt",
  16_384,
  8,
  1,
  Buffer.alloc(16).toString("base64url"),
  Buffer.alloc(64).toString("base64url"),
].join("$");

const slackTokenSchema = z
  .object({
    ok: z.literal(true),
    access_token: z.string().min(1),
    team: z.object({
      id: z.string().min(1),
      name: z.string().nullable().optional(),
    }),
    incoming_webhook: z.object({ channel_id: z.string().min(1) }),
    scope: z.string().optional(),
  })
  .passthrough();

function getOAuthConfig() {
  const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_CALLBACK_URL } =
    process.env;

  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !GOOGLE_CALLBACK_URL) {
    throw new HttpError(503, "Google OAuth is not configured");
  }

  return {
    clientId: GOOGLE_CLIENT_ID,
    clientSecret: GOOGLE_CLIENT_SECRET,
    callbackUrl: GOOGLE_CALLBACK_URL,
  };
}

function getFrontendOrigin(): string {
  return (process.env.FRONTEND_ORIGIN ?? "http://localhost:3000").replace(
    /\/$/,
    "",
  );
}

function getSlackOAuthConfig() {
  const { SLACK_CLIENT_ID, SLACK_CLIENT_SECRET, SLACK_CALLBACK_URL } =
    process.env;

  if (!SLACK_CLIENT_ID || !SLACK_CLIENT_SECRET || !SLACK_CALLBACK_URL) {
    throw new HttpError(503, "Slack OAuth is not configured");
  }

  return {
    clientId: SLACK_CLIENT_ID,
    clientSecret: SLACK_CLIENT_SECRET,
    callbackUrl: SLACK_CALLBACK_URL,
  };
}

function regenerateSession(session: Session): Promise<void> {
  return new Promise((resolve, reject) => {
    session.regenerate((error) => {
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    });
  });
}

async function authenticateSession(
  request: Request,
  userId: string,
): Promise<void> {
  await regenerateSession(request.session);
  request.session.userId = userId;
  await saveSession(request.session);
}

authRouter.post("/register", async (request, response) => {
  const parsed = registerSchema.safeParse(request.body);
  if (!parsed.success) {
    throw new HttpError(
      400,
      "Enter a valid email and a password of at least 12 characters",
    );
  }

  const email = parsed.data.email.toLowerCase();
  const passwordHash = await hashPassword(parsed.data.password);
  const name = email.slice(0, email.indexOf("@")) || email;
  const result = await pool.query<{
    id: string;
    email: string;
    name: string;
    avatarUrl: string | null;
  }>(
    `INSERT INTO users (google_subject, email, name, password_hash)
     VALUES (NULL, $1, $2, $3)
     ON CONFLICT DO NOTHING
     RETURNING id, email, name, avatar_url AS "avatarUrl"`,
    [email, name, passwordHash],
  );
  const user = result.rows[0];

  if (!user) {
    throw new HttpError(409, "An account with this email already exists");
  }

  await authenticateSession(request, user.id);
  response.status(201).json({ user });
});

authRouter.post("/login", async (request, response) => {
  const parsed = loginSchema.safeParse(request.body);
  if (!parsed.success) {
    throw new HttpError(400, "Enter a valid email and password");
  }

  const email = parsed.data.email.toLowerCase();
  const result = await pool.query<{
    id: string;
    email: string;
    name: string;
    avatarUrl: string | null;
    passwordHash: string | null;
  }>(
    `SELECT id, email, name, avatar_url AS "avatarUrl",
            password_hash AS "passwordHash"
     FROM users
     WHERE lower(email) = $1`,
    [email],
  );
  const user = result.rows[0];
  const passwordMatches = await verifyPassword(
    parsed.data.password,
    user?.passwordHash ?? dummyPasswordHash,
  );

  if (!user || !user.passwordHash || !passwordMatches) {
    throw new HttpError(401, "Invalid email or password");
  }

  await authenticateSession(request, user.id);
  response.json({
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      avatarUrl: user.avatarUrl,
    },
  });
});

authRouter.get("/google", async (request, response) => {
  const config = getOAuthConfig();
  const oauthClient = new OAuth2Client(
    config.clientId,
    config.clientSecret,
    config.callbackUrl,
  );
  const state = randomBytes(32).toString("base64url");
  const nonce = randomBytes(32).toString("base64url");

  request.session.oauthState = state;
  request.session.oauthNonce = nonce;
  await saveSession(request.session);

  response.redirect(
    oauthClient.generateAuthUrl({
      access_type: "online",
      nonce,
      prompt: "select_account",
      scope: ["openid", "email", "profile"],
      state,
    }),
  );
});

authRouter.get("/google/callback", async (request, response) => {
  const config = getOAuthConfig();
  const state = typeof request.query.state === "string" ? request.query.state : "";
  const expectedState = request.session.oauthState;
  const expectedNonce = request.session.oauthNonce;

  if (!expectedState || !expectedNonce) {
    throw new HttpError(400, "Invalid OAuth state");
  }

  const validState = stateMatches(expectedState, state);
  delete request.session.oauthState;
  delete request.session.oauthNonce;
  await saveSession(request.session);

  if (!validState) {
    throw new HttpError(400, "Invalid OAuth state");
  }

  if (typeof request.query.error === "string") {
    response.redirect(`${getFrontendOrigin()}/?auth=cancelled`);
    return;
  }

  if (typeof request.query.code !== "string") {
    throw new HttpError(400, "Missing OAuth authorization code");
  }

  const oauthClient = new OAuth2Client(
    config.clientId,
    config.clientSecret,
    config.callbackUrl,
  );
  const { tokens } = await oauthClient.getToken(request.query.code);

  if (!tokens.id_token) {
    throw new HttpError(401, "Google did not return an ID token");
  }

  const ticket = await oauthClient.verifyIdToken({
    idToken: tokens.id_token,
    audience: config.clientId,
  });
  const profile = ticket.getPayload();

  if (
    !profile?.sub ||
    !profile.email ||
    profile.email_verified !== true ||
    profile.nonce !== expectedNonce
  ) {
    throw new HttpError(401, "Google identity could not be verified");
  }

  const displayName = profile.name?.trim() || profile.email;
  let userId: string;

  try {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO users (google_subject, email, name, avatar_url)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (google_subject)
       DO UPDATE SET
         email = EXCLUDED.email,
         name = EXCLUDED.name,
         avatar_url = EXCLUDED.avatar_url,
         updated_at = now()
       RETURNING id`,
      [profile.sub, profile.email, displayName, profile.picture ?? null],
    );
    userId = result.rows[0].id;
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "23505"
    ) {
      throw new HttpError(409, "This email is already linked to another account");
    }

    throw error;
  }

  await authenticateSession(request, userId);

  response.redirect(`${getFrontendOrigin()}/dashboard`);
});

authRouter.get("/slack", requireAuth, async (request, response) => {
  const config = getSlackOAuthConfig();
  const state = randomBytes(32).toString("base64url");
  request.session.slackOauthState = state;
  await saveSession(request.session);

  const authorizationUrl = new URL("https://slack.com/oauth/v2/authorize");
  authorizationUrl.searchParams.set("client_id", config.clientId);
  authorizationUrl.searchParams.set("redirect_uri", config.callbackUrl);
  authorizationUrl.searchParams.set("scope", "chat:write,incoming-webhook");
  authorizationUrl.searchParams.set("state", state);
  response.redirect(authorizationUrl.toString());
});

authRouter.get("/slack/callback", requireAuth, async (request, response) => {
  const config = getSlackOAuthConfig();
  const expectedState = request.session.slackOauthState;
  const actualState =
    typeof request.query.state === "string" ? request.query.state : "";

  if (!expectedState) {
    throw new HttpError(400, "Invalid Slack OAuth state");
  }

  const validState = stateMatches(expectedState, actualState);
  delete request.session.slackOauthState;
  await saveSession(request.session);

  if (!validState) {
    throw new HttpError(400, "Invalid Slack OAuth state");
  }

  if (typeof request.query.error === "string") {
    response.redirect(`${getFrontendOrigin()}/dashboard?slack=cancelled`);
    return;
  }
  if (typeof request.query.code !== "string") {
    throw new HttpError(400, "Missing Slack authorization code");
  }

  const tokenResponse = await fetch("https://slack.com/api/oauth.v2.access", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code: request.query.code,
      redirect_uri: config.callbackUrl,
    }),
    signal: AbortSignal.timeout(10_000),
  });

  if (!tokenResponse.ok) {
    throw new HttpError(502, "Slack token exchange failed");
  }

  const tokenResult: unknown = await tokenResponse.json();
  const parsedToken = slackTokenSchema.safeParse(tokenResult);
  if (!parsedToken.success) {
    throw new HttpError(502, "Slack did not return a usable workspace connection");
  }

  const userId = request.session.userId;
  if (!userId) {
    throw new HttpError(401, "Authentication required");
  }

  const token = encryptToken(parsedToken.data.access_token);
  const scopes = parsedToken.data.scope?.split(",").filter(Boolean) ?? [];
  await pool.query(
    `INSERT INTO slack_connections (
       user_id, team_id, team_name, channel_id, access_token_ciphertext,
       access_token_iv, access_token_auth_tag, scopes, connected_at, revoked_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now(), NULL)
     ON CONFLICT (user_id)
     DO UPDATE SET
       team_id = EXCLUDED.team_id,
       team_name = EXCLUDED.team_name,
       channel_id = EXCLUDED.channel_id,
       access_token_ciphertext = EXCLUDED.access_token_ciphertext,
       access_token_iv = EXCLUDED.access_token_iv,
       access_token_auth_tag = EXCLUDED.access_token_auth_tag,
       scopes = EXCLUDED.scopes,
       connected_at = now(),
       revoked_at = NULL`,
    [
      userId,
      parsedToken.data.team.id,
      parsedToken.data.team.name ?? null,
      parsedToken.data.incoming_webhook.channel_id,
      token.ciphertext,
      token.iv,
      token.authTag,
      scopes,
    ],
  );

  response.redirect(`${getFrontendOrigin()}/dashboard?slack=connected`);
});

authRouter.post("/logout", async (request, response) => {
  await new Promise<void>((resolve, reject) => {
    request.session.destroy((error) => {
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    });
  });

  response.clearCookie("reachinbox.sid", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
  });
  response.status(204).end();
});
