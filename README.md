# ReachInbox Email Scheduler

Monorepo foundation for the ReachInbox email scheduler assignment.

## Project layout

- `apps/api` — Express API and TypeScript backend.
- `apps/web` — Next.js App Router frontend with TypeScript and Tailwind CSS.

PostgreSQL, Redis, and Elasticsearch are intended to run as managed services. Docker is not required.

## Requirements

- Node.js 22.18 or newer
- npm
- Managed PostgreSQL, BullMQ-compatible Redis, and Elasticsearch connection details

## Setup

1. Install dependencies from the repository root:

   ```sh
   npm install
   ```

2. Copy `.env.example` to `.env` and fill in the backend values for your services. Copy `apps/web/.env.example` to `apps/web/.env.local`. Do not commit either local env file.

   Set `SESSION_SECRET` to a random value of at least 32 bytes and `TOKEN_ENCRYPTION_KEY` to a random base64-encoded 32-byte key (generate either with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`). Configure the OAuth providers as described below, then set the resulting client IDs and secrets in `.env`.

### OAuth provider setup

For local development, register these exact callback URLs with each provider:

```text
Google: http://localhost:4000/auth/google/callback
Slack:  http://localhost:4000/auth/slack/callback
```

**Google**

1. In Google Cloud Console, select or create a project, configure the OAuth consent screen, and add your account as a test user while the app is in testing.
2. Create an OAuth client ID with application type **Web application**. Add the Google callback URL above under **Authorized redirect URIs**. No JavaScript origin is needed for this server-side callback flow.
3. Copy the client ID and client secret into `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Set `GOOGLE_CALLBACK_URL` to the exact registered callback.
4. Visit `http://localhost:3000`, click **Continue with Google**, and confirm successful login returns to `/dashboard`.

**Slack**

1. Create a Slack app at `https://api.slack.com/apps`, select the workspace for testing, then open **OAuth & Permissions**.
2. Add the Slack callback URL above under **Redirect URLs**. Under **Bot Token Scopes**, add `chat:write` and `incoming-webhook`.
3. Copy the app's **Client ID** and **Client Secret** into `SLACK_CLIENT_ID` and `SLACK_CLIENT_SECRET`; set `SLACK_CALLBACK_URL` to the exact registered callback.
4. Sign in to the dashboard first, open the profile menu, choose **Connect Slack**, and authorize the app. Slack asks which channel should receive notifications; select it in the consent flow. Confirm the dashboard shows the connection, then trigger a rate-limit event to verify a live message.

For production, register the public HTTPS callbacks instead (for example `https://YOUR_DOMAIN/auth/google/callback` and `https://YOUR_DOMAIN/auth/slack/callback`) and set the matching callback environment variables. `FRONTEND_ORIGIN` must be the same public origin. Google may require consent-screen verification before accounts outside the configured test-user list can sign in. Never reuse credentials that were exposed in chat; rotate them at the provider before deploying.

3. Apply the PostgreSQL schema and session-store migrations:

   ```sh
   npm run db:migrate --workspace @reachinbox/api
   ```

4. Start the API, worker, and frontend in separate terminals:

   ```sh
   npm run dev:api
   npm run dev:worker
   npm run dev:web
   ```

The API health endpoint is available at `http://localhost:4000/health`; the frontend runs at `http://localhost:3000`.

## Single-service deployment

For production, deploy this as one always-on Node.js service on a long-running host (not Vercel/serverless). Build with `npm run build` and start with `npm start`. The start command supervises the Express API on internal port `4001`, the BullMQ worker, and the Next.js web server on the host-provided `PORT` (defaults to `3000`). Next.js rewrites `/api`, `/auth`, `/admin/queues`, and `/health` to the internal API, so users access one origin and no separate worker service is needed. If any child process exits unexpectedly, the service shuts down so the host can restart the complete app.

Set the production OAuth callback URLs to the public origin, for example `https://YOUR_DOMAIN/auth/google/callback` and `https://YOUR_DOMAIN/auth/slack/callback`. Set `FRONTEND_ORIGIN` to that same origin. Leave `NEXT_PUBLIC_API_URL` unset in production so the browser uses the same-origin rewrite; the `apps/web/.env.example` value is only for local development. Run migrations with `npm run db:migrate --workspace @reachinbox/api` before accepting traffic. A long-running host is required: Vercel cannot keep this BullMQ worker alive without an external worker or scheduled invocations.

### Railway deployment

1. Push the repository to GitHub and create a Railway project from that repository. Use the repository root as the service root; this is one service, not separate API/worker services.
2. Set the build command to `npm run build`, the start command to `npm start`, and the health-check path to `/health`. Do not set `PORT`; Railway provides it.
3. Add the variables from `.env.example` in Railway's service variables. Use newly rotated credentials. Keep `NEXT_PUBLIC_API_URL` unset; set `FRONTEND_ORIGIN` to the public origin and the OAuth callback URLs to the corresponding `/auth/.../callback` URLs.
4. Configure Railway's pre-deploy command as `npm run db:migrate --workspace @reachinbox/api` so pending migrations run before the service starts.
5. Generate a Railway domain, then add that exact origin and callback URLs to the Google and Slack OAuth application settings. Redeploy after updating the variables.

The root `package.json` declares Node.js 22.18 or newer. Do not deploy this service to Vercel: serverless functions cannot keep its BullMQ worker running persistently without changing the no-cron requirement.

## Available checks

```sh
npm run build
npm run lint
npm test --workspace @reachinbox/api
```

During local development, the API, worker, and frontend run in separate terminals; production combines them into one long-running deployment. Authentication supports Google OAuth and email/password signup and login. Passwords are stored as salted scrypt hashes and new passwords must be at least 12 characters. Email verification and password recovery are not implemented yet. Google OAuth uses a server-side PostgreSQL session store; `GET /auth/google` starts login, the callback redirects to `/dashboard`, `POST /auth/register` and `POST /auth/login` create email/password sessions, `GET /api/me` returns the signed-in user, and `POST /auth/logout` ends the session. Protected email endpoints include `GET /api/emails/scheduled`, `GET /api/emails/sent`, `GET /api/emails/counts`, and `GET /api/emails/:id`.

Create a sender with `POST /api/senders`, then submit a batch to `POST /api/email-batches`. The batch request includes a sender ID, recipients, subject/body, ISO start time, spacing, hourly limit, and UUID idempotency key. The API persists jobs and outbox events in one PostgreSQL transaction. A continuously running dispatcher transfers outbox rows to BullMQ using stable job IDs, so a crash between database commit and queue insertion is recoverable. BullMQ delayed jobs persist in Redis; database outbox events beyond BullMQ's safe delay horizon are deferred and picked up by the dispatcher later.

The worker's concurrency, minimum sender spacing, and global per-sender hourly cap come from environment settings. Redis Lua reservations enforce fixed UTC-hour counters and spacing atomically across worker instances; each batch's hourly limit is enforced in addition to the global cap. A per-sender Redis lock prevents simultaneous SMTP sends from different workers. Completed queue records are retained for seven days and failed records for 30 days; PostgreSQL keeps the durable email history. Temporary SMTP 4xx rejections are retried; unknown outcomes are marked ambiguous and not retried automatically, because SMTP cannot guarantee exactly-once delivery after a connection failure.

The Slack connect flow exchanges OAuth codes server-side and stores the bot token encrypted with AES-256-GCM. When a global sender hourly cap is reached, a unique event is persisted per sender/hour and the worker posts to the channel selected during Slack authorization. Slack API failures retry with backoff; disconnected users create no notification event, and disconnect revokes the token.

The PostgreSQL migrations create users, senders, email batches/jobs/attempts, Slack connections and rate-limit events, the durable outbox, and the session store. Composite foreign keys keep batches and jobs associated with senders belonging to the same user. SMTP credentials are supplied through environment configuration rather than stored in plaintext.

Elasticsearch uses `ELASTICSEARCH_URL` and `ELASTICSEARCH_API_KEY` from the backend environment, with an optional `ELASTICSEARCH_INDEX` override (default `reachinbox-emails-v1`). When configured, the worker creates the index and consumes durable `email.index` outbox events; updates are upserted by email-job ID. Indexing is eventually consistent and failed events retry with backoff. Migration `006_email_search_backfill.sql` enqueues existing email jobs for indexing. `GET /api/emails/search?q=...` requires a signed-in user and scopes every query to that user's records; the dashboard search matches recipient addresses and subjects. Search returns `503` if Elasticsearch is not configured.

The read-only live BullMQ dashboard is served at `/admin/queues`. To enable it, set `QUEUE_DASHBOARD_USER_IDS` to a comma-separated allowlist of Google-authenticated user IDs (available from `GET /api/me`). The dashboard is inaccessible to other users; if the allowlist is empty, the route is not mounted. Queue contents are shared operational data, so keep this allowlist limited to trusted administrators.
