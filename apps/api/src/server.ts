import cors from "cors";
import express from "express";
import session from "express-session";
import connectPgSimple from "connect-pg-simple";
import { createBullBoard } from "@bull-board/api";
import { BullMQAdapter } from "@bull-board/api/bullMQAdapter";
import { ExpressAdapter } from "@bull-board/express";
import { Queue } from "bullmq";
import { pool } from "./db/pool.ts";
import { HttpError } from "./http-error.ts";
import { createRedisConnection } from "./queue/redis.ts";
import { EMAIL_QUEUE_NAME } from "./queue/email-queue.ts";
import { apiRouter } from "./routes/api.ts";
import { authRouter } from "./routes/auth.ts";

const app = express();
const port = Number(process.env.PORT ?? 4000);
const sessionSecret = process.env.SESSION_SECRET;
const frontendOrigin = (
  process.env.FRONTEND_ORIGIN?.trim() || "http://localhost:3000"
).replace(/\/$/, "");

if (!sessionSecret || Buffer.byteLength(sessionSecret) < 32) {
  throw new Error("SESSION_SECRET must be set to at least 32 bytes");
}

if (process.env.NODE_ENV === "production") {
  app.set("trust proxy", 1);
}

const PgSessionStore = connectPgSimple(session);
const sessionStore = new PgSessionStore({
  pool,
  tableName: "user_sessions",
  createTableIfMissing: false,
});
const queueDashboardUserIds = new Set(
  (process.env.QUEUE_DASHBOARD_USER_IDS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean),
);
let dashboardQueue: Queue | undefined;
let dashboardRedis: ReturnType<typeof createRedisConnection> | undefined;

app.use(
  cors({
    origin: frontendOrigin,
    credentials: true,
  }),
);
app.use(express.json({ limit: "2mb" }));
app.use(
  session({
    name: "reachinbox.sid",
    secret: sessionSecret,
    store: sessionStore,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      maxAge: 7 * 24 * 60 * 60 * 1000,
    },
  }),
);

app.get("/health", (_request, response) => {
  response.json({ status: "ok" });
});

app.use("/auth", authRouter);
app.use("/api", apiRouter);

if (queueDashboardUserIds.size > 0) {
  dashboardRedis = createRedisConnection();
  dashboardQueue = new Queue(EMAIL_QUEUE_NAME, { connection: dashboardRedis });

  const serverAdapter = new ExpressAdapter();
  serverAdapter.setBasePath("/admin/queues");
  createBullBoard({
    queues: [new BullMQAdapter(dashboardQueue, { readOnlyMode: true })],
    serverAdapter,
  });

  app.use("/admin/queues", (request, response, next) => {
    if (!request.session.userId) {
      response.status(401).json({ error: "Authentication required" });
      return;
    }
    if (!queueDashboardUserIds.has(request.session.userId)) {
      response.status(403).json({ error: "Queue dashboard access denied" });
      return;
    }
    next();
  });
  app.use("/admin/queues", serverAdapter.getRouter());
}

app.use(
  (
    error: unknown,
    _request: express.Request,
    response: express.Response,
    next: express.NextFunction,
  ) => {
    if (response.headersSent) {
      next(error);
      return;
    }

    if (error instanceof HttpError) {
      response.status(error.statusCode).json({ error: error.message });
      return;
    }

    console.error("Unhandled API request error");
    response.status(500).json({ error: "Internal server error" });
  },
);

const server = app.listen(port, "0.0.0.0", () => {
  console.info(`API listening on port ${port}`);
});

async function shutdown(): Promise<void> {
  server.close(async (error) => {
    if (error) {
      console.error("HTTP server shutdown failed", error.message);
      process.exitCode = 1;
    }
    try {
      await dashboardQueue?.close();
      if (dashboardRedis && dashboardRedis.status !== "end") {
        await dashboardRedis.quit();
      }
      await pool.end();
    } catch (shutdownError) {
      console.error(
        "API resource shutdown failed",
        shutdownError instanceof Error ? shutdownError.message : "Unknown error",
      );
      process.exitCode = 1;
    }
  });
}

process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
