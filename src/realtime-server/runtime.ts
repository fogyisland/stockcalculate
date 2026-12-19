/**
 * Realtime WS runtime mounted inside the unified Next.js HTTP server.
 *
 * Responsibilities:
 *   - Validate session cookie + permissions before WS upgrade is accepted
 *   - Track per-client subscriptions via SubscriptionManager
 *   - Mirror global subscription union to the Python akshare daemon via PythonBridge
 *   - Fan out Python 'update' messages to interested clients
 *   - Send a snapshot + status message to each new client on connect
 *   - Serve bridge snapshot/health HTTP endpoints under the realtime virtual dir
 */
import type { IncomingMessage, ServerResponse } from "http";
import type { Duplex } from "stream";
import type { PrismaClient } from "@prisma/client";
import { WebSocketServer, type WebSocket } from "ws";
import { validateSessionCookie } from "./auth";
import { SubscriptionManager } from "./subscription-manager";
import { PythonBridge } from "./python-bridge";
import { isTradingTime } from "../lib/is-trading-time";
import { sanitizeRunStats } from "../lib/realtime-daemon-logic";
import type { DaemonRunStats, DaemonRuntimeTelemetry } from "../lib/realtime-daemon-types";
import {
  REALTIME_HEALTH_PATH,
  REALTIME_SNAPSHOT_PATH,
  REALTIME_WS_PATH,
} from "./paths";
import type { ClientMessage, ServerMessage } from "./types";

const log = {
  info: (m: string) => console.log(`[realtime] ${m}`),
  warn: (m: string) => console.warn(`[realtime] ${m}`),
};

interface AuthedSocket extends WebSocket {
  userId: number;
  username: string;
}

export interface RealtimeRuntime {
  /** Authenticate and upgrade a WebSocket request on REALTIME_WS_PATH. */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void>;
  /** Serve bridge HTTP endpoints; returns true when the request was handled. */
  handleHttp(req: IncomingMessage, res: ServerResponse): boolean;
  /** Live bridge state + latest daemon stats for the daemon manager. */
  getTelemetry(): DaemonRuntimeTelemetry;
  /**
   * 开始连接 Python 守护进程（幂等）。
   *
   * **不会自动调用**：守护进程没起来时连接只会得到 ECONNREFUSED 刷屏，
   * 由 `server.ts` 在确认环境就绪且守护进程已拉起后才调用。
   */
  startBridge(): void;
  /** 断开与 Python 守护进程的连接并停止重连（幂等）。 */
  stopBridge(): void;
  /** Stop background loops, disconnect clients and close the Python bridge. */
  close(): Promise<void>;
}

function send(ws: WebSocket, msg: ServerMessage): void {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function statusMessage(): ServerMessage {
  const trading = isTradingTime();
  return {
    type: "status",
    trading,
    serverTime: new Date().toISOString(),
    reason: trading ? null : "非交易时段",
  };
}

function getPathname(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  try {
    return new URL(rawUrl, "http://localhost").pathname;
  } catch {
    return null;
  }
}

/** Whether a raw request URL targets the realtime WS virtual directory. */
export function isRealtimeWsPath(rawUrl: string | undefined): boolean {
  return getPathname(rawUrl) === REALTIME_WS_PATH;
}

function rejectUpgrade(socket: Duplex, status: number, reason: string): void {
  if (socket.destroyed) return;
  socket.write(
    `HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`
  );
  socket.destroy();
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function createRealtimeRuntime(prisma: PrismaClient): RealtimeRuntime {
  const subs = new SubscriptionManager();
  const bridge = new PythonBridge();
  const wss = new WebSocketServer({ noServer: true });

  let latestStats: DaemonRunStats | null = null;
  let latestStatsAt: number | null = null;

  bridge.onQuote((msg) => {
    if (msg.type === "update" || msg.type === "snapshot") {
      subs.setLastQuotes(msg.quotes);
      subs.forEachClientInterest(msg.quotes, send);
    } else if (msg.type === "stats") {
      const stats = sanitizeRunStats(msg.stats);
      if (stats) {
        latestStats = stats;
        latestStatsAt = Date.now();
      } else {
        log.warn("ignored malformed stats message from python daemon");
      }
    }
  });

  // Whenever the global union of subscriptions changes, push it to the
  // Python daemon so it knows which codes to poll.
  // Registered regardless of bridge state, so an early union update from an
  // early-subscribing client is not lost once the bridge starts.
  subs.onUnionChange((union) => {
    bridge.setSubscriptions(union);
  });

  // NOTE: 这里**不**调用 bridge.start() —— 守护进程没起来时连接只会得到
  // ECONNREFUSED 刷屏。由 server.ts 通过 startBridge() 在环境就绪且守护进程
  // 已拉起之后触发（见 src/lib/realtime-env-gate.ts）。

  const aliveClients = new WeakSet<WebSocket>();

  wss.on("connection", (ws: WebSocket) => {
    const authed = ws as AuthedSocket;
    subs.addClient(ws);
    aliveClients.add(ws);
    log.info(`user ${authed.userId} (${authed.username}) connected`);

    send(ws, statusMessage());

    ws.on("pong", () => {
      aliveClients.add(ws);
    });

    ws.on("message", (raw) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(raw.toString()) as ClientMessage;
      } catch {
        send(ws, { type: "error", message: "invalid json" });
        return;
      }
      if (msg.action === "subscribe" || msg.action === "unsubscribe") {
        if (!Array.isArray(msg.codes)) {
          send(ws, { type: "error", message: "codes must be an array" });
          return;
        }
        const validCodes = msg.codes
          .filter((c): c is string => typeof c === "string" && /^\d{6}$/.test(c))
          .slice(0, 200);
        if (msg.action === "subscribe") subs.subscribe(ws, validCodes);
        else subs.unsubscribe(ws, validCodes);
      }
    });

    ws.on("close", () => {
      subs.removeClient(ws);
      log.info(`user ${authed.userId} disconnected`);
    });
  });

  const heartbeatInterval = setInterval(() => {
    for (const ws of wss.clients) {
      if (!aliveClients.has(ws)) {
        ws.terminate();
        continue;
      }
      aliveClients.delete(ws);
      try {
        ws.ping();
      } catch {
        ws.terminate();
      }
    }
  }, 30_000);

  // Push a status refresh every 60s so off-hours clients learn about state changes
  const statusInterval = setInterval(() => {
    const status = statusMessage();
    for (const ws of wss.clients) send(ws, status);
  }, 60_000);

  const handleUpgrade = async (
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer
  ): Promise<void> => {
    let auth: Awaited<ReturnType<typeof validateSessionCookie>>;
    try {
      auth = await validateSessionCookie(prisma, req.headers.cookie);
    } catch (err) {
      log.warn(`session validation failed: ${describeError(err)}`);
      rejectUpgrade(socket, 500, "Internal Server Error");
      return;
    }
    if (!auth) {
      rejectUpgrade(socket, 401, "Unauthorized");
      return;
    }
    if (!auth.permissions.includes("realtime:read")) {
      rejectUpgrade(socket, 403, "Forbidden");
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      (ws as AuthedSocket).userId = auth.userId;
      (ws as AuthedSocket).username = auth.username;
      wss.emit("connection", ws, req);
    });
  };

  const handleHttp = (req: IncomingMessage, res: ServerResponse): boolean => {
    const pathname = getPathname(req.url);
    if (pathname !== REALTIME_HEALTH_PATH && pathname !== REALTIME_SNAPSHOT_PATH) {
      return false;
    }
    if (req.method !== "GET") {
      res.writeHead(405, { Allow: "GET" });
      res.end();
      return true;
    }
    if (pathname === REALTIME_HEALTH_PATH) {
      res.writeHead(200, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
      res.end("ok");
      return true;
    }

    const remote = req.socket.remoteAddress ?? "";
    const isLoopback = remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
    if (!isLoopback) {
      res.writeHead(403, { "Content-Type": "text/plain" });
      res.end("forbidden");
      return true;
    }

    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://localhost");
    } catch (err) {
      log.warn(`invalid snapshot request url: ${describeError(err)}`);
      res.writeHead(400, { "Content-Type": "text/plain" });
      res.end("bad request");
      return true;
    }
    const codes = (url.searchParams.get("codes") ?? "")
      .split(",")
      .filter((c) => /^\d{6}$/.test(c));
    const snap = subs.snapshotForCodes(codes);
    res.writeHead(200, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify({ quotes: snap }));
    return true;
  };

  const getTelemetry = (): DaemonRuntimeTelemetry => ({
    bridge: bridge.getStatus(),
    runStats: latestStats,
    runStatsAt: latestStatsAt,
  });

  const close = async (): Promise<void> => {
    clearInterval(statusInterval);
    clearInterval(heartbeatInterval);
    bridge.stop();
    const closed = new Promise<void>((resolve) => {
      wss.close(() => resolve());
    });
    for (const client of wss.clients) client.terminate();
    await closed;
  };

  return {
    handleUpgrade,
    handleHttp,
    getTelemetry,
    startBridge: () => bridge.start(),
    stopBridge: () => bridge.stop(),
    close,
  };
}
