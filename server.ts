/**
 * Unified HTTP entrypoint: Next.js pages/APIs and the realtime WS bridge share
 * one port (default 3855). Realtime is mounted under virtual directories:
 *   - ws://<host>:3855/realtime/ws               (WebSocket)
 *   - http://<host>:3855/realtime/bridge/snapshot (internal bridge snapshot)
 *   - http://<host>:3855/realtime/bridge/healthz  (health probe)
 *   - http://<host>:3855/healthz                  (process liveness probe)
 *
 * 说明：9002 被同机其他项目（E:\ToolDevelop\Stockbouns）的 Next 应用占用，
 * 因此不再单独开实时端口，所有页面与服务统一走 PORT（默认 3855）。
 *
 * 端口解析顺序：`--port 3855` / `--port=3855` / `-p 3855` > 环境变量 PORT >
 * 默认 3855。命令行走参数是为了让 `npm run start:prod` 在 Windows 与 Linux 上
 * 表现一致（不依赖 `PORT=3855 ...` 这种 POSIX 专属写法）。
 */
import { createServer, type IncomingMessage, type ServerResponse } from "http";
import { parse } from "url";
import path from "path";
import { fileURLToPath } from "url";

// 应用根目录（== 仓库根目录）注入环境变量：`src/lib/app-paths.ts` 据此解析
// `data/`、`scripts/`、`prisma/` 的绝对位置，与进程启动目录无关。
// 必须在任何应用模块被 import 之前执行（本文件对 Next.js 全部使用动态 import）。
const APP_ROOT = path.dirname(fileURLToPath(import.meta.url));
process.env.APP_ROOT = APP_ROOT;

const isProd =
  process.argv.includes("--prod") || process.env.NODE_ENV === "production";
const dev = !isProd;
Object.assign(process.env, { NODE_ENV: dev ? "development" : "production" });

const DEFAULT_PORT = 3855;

/** Parse a port string, rejecting anything outside 1..65535 (no silent fallback). */
function parsePort(raw: string | undefined, source: string): number | null {
  if (raw === undefined || raw.trim() === "") return null;
  const parsed = Number(raw.trim());
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`[server] ${source} 不是合法端口（1-65535）：${raw}`);
  }
  return parsed;
}

/**
 * Read `--port 3855` / `--port=3855` / `-p 3855` from argv. A CLI flag wins over
 * `process.env.PORT` so `npm run start:prod` pins the port without depending on
 * shell-specific env syntax (works identically on Windows and Linux).
 */
function portFromArgv(argv: string[]): number | null {
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--port" || arg === "-p") {
      const value = parsePort(argv[index + 1], arg);
      if (value === null) throw new Error(`[server] ${arg} 缺少端口值`);
      return value;
    }
    if (arg.startsWith("--port=")) {
      const value = parsePort(arg.slice("--port=".length), "--port");
      if (value === null) throw new Error("[server] --port= 缺少端口值");
      return value;
    }
  }
  return null;
}

const port =
  portFromArgv(process.argv.slice(2)) ??
  parsePort(process.env.PORT, "PORT") ??
  DEFAULT_PORT;
const hostname = process.env.HOST ?? "0.0.0.0";

function describeError(err: unknown): string {
  return err instanceof Error ? err.stack ?? err.message : String(err);
}

function intFromEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

/**
 * Lightweight liveness endpoint served before Next.js so cloud load balancers
 * don't pay for the React/route pipeline (and don't hit auth).
 */
function handleLiveness(
  req: IncomingMessage,
  res: ServerResponse,
): boolean {
  const pathname = (req.url ?? "/").split("?")[0];
  if (pathname !== "/healthz") return false;
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD", "Content-Type": "text/plain" });
    res.end("method not allowed");
    return true;
  }
  const body = JSON.stringify({
    status: "ok",
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  });
  res.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(req.method === "HEAD" ? undefined : body);
  return true;
}

async function main(): Promise<void> {
  const { default: next } = await import("next");
  const { PrismaClient } = await import("@prisma/client");
  const { createRealtimeRuntime, isRealtimeWsPath } = await import(
    "./src/realtime-server/runtime"
  );

  const app = next({ dev, hostname, port });
  const handle = app.getRequestHandler();

  // prepare() also loads .env files, so construct PrismaClient afterwards.
  await app.prepare();
  const handleUpgrade = app.getUpgradeHandler();

  const prisma = new PrismaClient();
  const runtime = createRealtimeRuntime(prisma);
  const { RealtimeDaemonManager } = await import(
    "./src/lib/realtime-daemon-manager"
  );
  const daemonManager = RealtimeDaemonManager.getInstance();
  daemonManager.attachTelemetry(() => runtime.getTelemetry());
  try {
    await daemonManager.start();
  } catch (err) {
    console.error("[realtime-daemon] manager start failed:", describeError(err));
  }

  const server = createServer((req, res) => {
    if (handleLiveness(req, res)) return;
    if (runtime.handleHttp(req, res)) return;
    const parsedUrl = parse(req.url ?? "/", true);
    handle(req, res, parsedUrl).catch((err) => {
      console.error("[server] request failed:", describeError(err));
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end("Internal Server Error");
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });

  // Keep-alive tuning for reverse proxies / cloud load balancers. The server
  // keep-alive is kept slightly higher than typical proxy idle timeouts so the
  // proxy reuses sockets instead of racing a FIN from Node.
  const keepAliveTimeout = intFromEnv(
    "HTTP_KEEP_ALIVE_TIMEOUT_MS",
    65_000,
    1_000,
    300_000,
  );
  server.keepAliveTimeout = keepAliveTimeout;
  server.headersTimeout = keepAliveTimeout + 5_000;

  server.on("upgrade", (req, socket, head) => {
    if (isRealtimeWsPath(req.url)) {
      runtime.handleUpgrade(req, socket, head).catch((err) => {
        console.error("[realtime] upgrade failed:", describeError(err));
        if (!socket.destroyed) {
          socket.write("HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n");
          socket.destroy();
        }
      });
      return;
    }
    handleUpgrade(req, socket, head).catch((err) => {
      console.error("[server] upgrade failed:", describeError(err));
      if (!socket.destroyed) socket.destroy();
    });
  });

  server.once("error", (err) => {
    console.error(`[server] listen on ${hostname}:${port} failed:`, describeError(err));
    process.exit(1);
  });

  server.listen(port, hostname, () => {
    console.log(
      `[server] ready on http://localhost:${port} (dev=${dev}, realtime ws=/realtime/ws)`
    );
  });

  process.on("unhandledRejection", (reason) => {
    console.error("[server] unhandled rejection:", describeError(reason));
  });

  let isShuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`[server] ${signal} received, shutting down`);
    const forceExit = setTimeout(() => {
      console.error("[server] shutdown timed out, forcing exit");
      process.exit(1);
    }, 5000);
    forceExit.unref();
    try {
      await daemonManager.shutdown();
      await runtime.close();
      await prisma.$disconnect();
    } catch (err) {
      console.error("[server] shutdown cleanup failed:", describeError(err));
    }
    server.close(() => process.exit(0));
    server.closeIdleConnections();
  };

  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
}

main().catch((err) => {
  console.error("[server] fatal:", describeError(err));
  process.exit(1);
});
