import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const webDirectory = resolve(root, "apps/web");
const apiDirectory = resolve(root, "apps/api");
const webPort = process.env.PORT ?? "3000";
const apiPort = "4001";
const nextCli = resolve(webDirectory, "node_modules/next/dist/bin/next");

if (!/^\d+$/.test(webPort) || Number(webPort) < 1 || Number(webPort) > 65535) {
  throw new Error("PORT must be a valid TCP port");
}

const services = [
  {
    name: "api",
    cwd: apiDirectory,
    args: [resolve(apiDirectory, "dist/server.js")],
    env: {
      ...process.env,
      PORT: apiPort,
      FRONTEND_ORIGIN:
        process.env.FRONTEND_ORIGIN?.trim() || `http://localhost:${webPort}`,
    },
  },
  {
    name: "worker",
    cwd: apiDirectory,
    args: [resolve(apiDirectory, "dist/worker.js")],
    env: process.env,
  },
  {
    name: "web",
    cwd: webDirectory,
    args: [nextCli, "start", "--hostname", "0.0.0.0", "--port", webPort],
    env: process.env,
  },
];

const children = new Map();
let stopping = false;
let forceStopTimer;

function stop(exitCode) {
  if (stopping) {
    return;
  }
  stopping = true;
  process.exitCode = exitCode;
  for (const child of children.values()) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
    }
  }
  forceStopTimer = setTimeout(() => {
    for (const child of children.values()) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
      }
    }
  }, 15_000);
  forceStopTimer.unref();
}

for (const service of services) {
  const child = spawn(process.execPath, service.args, {
    cwd: service.cwd,
    env: service.env,
    stdio: "inherit",
  });
  children.set(service.name, child);
  child.on("error", (error) => {
    console.error(`${service.name} failed to start: ${error.message}`);
    stop(1);
  });
  child.on("exit", (code, signal) => {
    children.delete(service.name);
    if (!stopping) {
      console.error(
        `${service.name} exited unexpectedly (${signal ?? `code ${code ?? "unknown"}`})`,
      );
      stop(code ?? 1);
    }
    if (stopping && children.size === 0) {
      clearTimeout(forceStopTimer);
    }
  });
}

process.once("SIGINT", () => stop(0));
process.once("SIGTERM", () => stop(0));
