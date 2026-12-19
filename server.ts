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
import type { PrismaClient } from "@prisma/client";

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

/**
 * 未初始化时的 Prisma 占位：任何属性访问都抛错。
 *
 * 首次部署没有 `DATABASE_URL` 时不能构造真实客户端（可能直接抛错），而初始化向导
 * 本身不需要数据库。真正访问数据库的路径（如 WS 鉴权）各自有 try/catch，会返回 500。
 */
function createUnavailablePrisma(): PrismaClient {
  return new Proxy({} as PrismaClient, {
    get(_target, property) {
      throw new Error(
        `数据库未配置（站点未初始化），无法访问 prisma.${String(property)}`,
      );
    },
  });
}

/**
 * 未初始化时仍然放行的路径前缀（其余一律熔断到 `/init`）。
 *
 * - `/init`、`/api/init`：向导本身；
 * - `/_next`、`/__next`、`/favicon`：Next 静态资源与 dev HMR；
 * - `/healthz`：进程存活探针，由 `handleLiveness` 先行处理。
 */
const INIT_ALLOWED_PREFIXES = ["/init", "/api/init", "/_next", "/__next", "/favicon"];

/** 前缀是否命中：`/init` 命中 `/init`、`/init/...`，但不命中 `/admin/init`。 */
function matchesPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

function isInitAllowedPath(pathname: string): boolean {
  return INIT_ALLOWED_PREFIXES.some((prefix) => matchesPrefix(pathname, prefix));
}

function requestPathname(rawUrl: string | undefined): string {
  const raw = rawUrl ?? "/";
  const queryIndex = raw.indexOf("?");
  return queryIndex >= 0 ? raw.slice(0, queryIndex) : raw;
}

/**
 * 初始化熔断：
 *
 * - **未初始化**（进程内没有 `DATABASE_URL`）：除向导与静态资源外，页面请求 302 跳
 *   `/init`，API 请求返回 503 —— 此时数据库不可用，任何业务页面都没有意义；
 * - **已初始化**：`/init` 与 `/api/init` 直接封禁（页面跳登录、API 403）。
 *
 * 判定放在 Node 侧的 HTTP 入口，而不是中间件：中间件跑在 edge runtime，读运行期
 * 环境变量不可靠，而这里与 API 路由用的是同一个 `process.env`。
 */
function handleInitGate(
  req: IncomingMessage,
  res: ServerResponse,
  uninitialized: boolean,
): boolean {
  const pathname = requestPathname(req.url);

  if (uninitialized) {
    if (isInitAllowedPath(pathname)) return false;
    if (pathname.startsWith("/api/")) {
      res.writeHead(503, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(
        JSON.stringify({
          error: "站点尚未初始化，请先打开 /init",
          code: "not_initialized",
        }),
      );
      return true;
    }
    res.writeHead(302, { Location: "/init", "Cache-Control": "no-store" });
    res.end();
    return true;
  }

  if (pathname === "/init" || pathname.startsWith("/init/")) {
    res.writeHead(302, { Location: "/login", "Cache-Control": "no-store" });
    res.end();
    return true;
  }
  if (pathname === "/api/init" || pathname.startsWith("/api/init/")) {
    res.writeHead(403, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(
      JSON.stringify({
        error: "站点已完成初始化，/init 已封禁",
        code: "forbidden",
      }),
    );
    return true;
  }
  return false;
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

  // 首次部署（进程内没有 DATABASE_URL）：全站熔断到免登录向导 /init。
  // 判定放在 Node 侧（中间件跑在 edge runtime，读运行期环境变量不可靠）。
  const { isUninitialized } = await import("./src/lib/init-guard");
  const uninitialized = isUninitialized();
  if (uninitialized) {
    console.log("");
    console.log("========== 站点未初始化 ==========");
    console.log("检测到 DATABASE_URL 未配置，全站请求已熔断到初始化向导。");
    console.log(`打开 http://<本机或内网地址>:${port}/init 完成初始化（无需登录）`);
    console.log("初始化完成前向导不限制访问来源，请勿把端口暴露给不可信网络。");
    console.log("==================================");
    console.log("");
  }

  // 未初始化时不构造真实 PrismaClient：没有 DATABASE_URL 时它可能直接抛错，
  // 而向导本身不需要数据库。用「任何访问都抛错」的代理占位 —— 真正用到数据库的
  // 路径（WS 鉴权等）会被各自的 try/catch 兜住并返回 500。
  const prisma: PrismaClient = uninitialized
    ? createUnavailablePrisma()
    : new PrismaClient();
  const runtime = createRealtimeRuntime(prisma);
  const { RealtimeDaemonManager } = await import(
    "./src/lib/realtime-daemon-manager"
  );
  const {
    checkRealtimeEnv,
    isRealtimeAutostartDisabled,
    realtimeEnvHint,
  } = await import("./src/lib/realtime-env-gate");
  const daemonManager = RealtimeDaemonManager.getInstance();
  daemonManager.attachTelemetry(() => runtime.getTelemetry());

  // 实时行情的启动闸门：虚拟环境 / Python 依赖没就绪时，既不拉起守护进程，
  // 也不连接 Python 桥接 —— 避免首次部署时崩溃循环与 ECONNREFUSED 刷屏。
  // 环境就绪后需要重启服务才会生效（守护进程的解释器在构造时就固定了）。
  let realtimeEnvReady = false;
  try {
    const gate = await checkRealtimeEnv();
    realtimeEnvReady = gate.ready;
    if (!gate.ready) {
      console.warn(
        `[realtime] 环境未就绪，已跳过守护进程与桥接启动：${gate.reason}`,
      );
      console.warn(`[realtime] ${realtimeEnvHint()}`);
      await daemonManager.ensureReady();
    } else if (isRealtimeAutostartDisabled()) {
      console.log(
        "[realtime] REALTIME_AUTOSTART 已关闭，守护进程不自动启动（可在「行情守护」页手动启动）",
      );
      await daemonManager.ensureReady();
    } else {
      await daemonManager.start();
    }
  } catch (err) {
    console.error("[realtime-daemon] manager start failed:", describeError(err));
  }

  // 桥接跟随守护进程的实际状态：守护进程在跑才连接，停了就断开。
  // 这样管理员在页面上手动启停守护进程时，桥接会自动跟上，不会残留重连噪音。
  const syncBridge = async (): Promise<void> => {
    try {
      if (!realtimeEnvReady) {
        runtime.stopBridge();
        return;
      }
      const status = await daemonManager.getStatus();
      const state = status.process.state;
      const active =
        status.config.enabled &&
        (state === "starting" || state === "running" || state === "restarting");
      if (active) runtime.startBridge();
      else runtime.stopBridge();
    } catch (err) {
      console.error("[realtime] bridge sync failed:", describeError(err));
    }
  };
  await syncBridge();
  const bridgeSyncTimer = setInterval(() => {
    void syncBridge();
  }, 15_000);
  bridgeSyncTimer.unref();

  const server = createServer((req, res) => {
    if (handleLiveness(req, res)) return;
    if (handleInitGate(req, res, uninitialized)) return;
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
    if (uninitialized) {
      // 未初始化：数据库不可用，WS 鉴权必然失败，直接拒绝（避免无意义的 500）。
      if (!socket.destroyed) {
        socket.write("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
        socket.destroy();
      }
      return;
    }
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
      clearInterval(bridgeSyncTimer);
      await daemonManager.shutdown();
      await runtime.close();
      if (!uninitialized) await prisma.$disconnect();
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
