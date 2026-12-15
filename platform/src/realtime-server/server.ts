/**
 * Realtime WS bridge server. Runs on port 9003.
 *
 * 说明：9002 已被同机另一个项目（E:\ToolDevelop\Stockbouns）的 Next 应用占用，
 * 因此默认端口改为 9003，可通过 REALTIME_PORT 覆盖。
 *
 * Responsibilities:
 *   - HTTP server with WS upgrade + /healthz probe
 *   - Validate session cookie + permissions before upgrade accepted
 *   - Track per-client subscriptions via SubscriptionManager
 *   - Mirror global subscription union to the Python akshare daemon via PythonBridge
 *   - Fan out Python 'update' messages to interested clients
 *   - Send a snapshot + status message to each new client on connect
 */
import http from "http";
import { PrismaClient } from "@prisma/client";
import { WebSocketServer, type WebSocket } from "ws";
import { validateSessionCookie } from "./auth";
import { SubscriptionManager } from "./subscription-manager";
import { PythonBridge } from "./python-bridge";
import { isTradingTime } from "@/lib/is-trading-time";
import type { ClientMessage, ServerMessage } from "./types";

const PORT = Number(process.env.REALTIME_PORT ?? 9003);
const log = {
  info: (m: string) => console.log(`[realtime] ${m}`),
  warn: (m: string) => console.warn(`[realtime] ${m}`),
};

interface AuthedSocket extends WebSocket {
  userId: number;
  username: string;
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

async function main(): Promise<void> {
  const prisma = new PrismaClient();
  const subs = new SubscriptionManager();
  const bridge = new PythonBridge();

  bridge.onQuote((msg) => {
    if (msg.type === "update") {
      subs.setLastQuotes(msg.quotes);
      subs.forEachClientInterest(msg.quotes, send);
    }
  });

  // Whenever the global union of subscriptions changes, push it to the
  // Python daemon so it knows which codes to poll.
  // Register BEFORE bridge.start() so an early union update from an
  // early-subscribing client is not lost (the handler list must already exist).
  subs.onUnionChange((union) => {
    bridge.setSubscriptions(union);
  });

  bridge.start();

  const httpServer = http.createServer(async (req, res) => {
    if (req.url === "/healthz") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
      return;
    }
    if (req.url?.startsWith("/snapshot")) {
      const url = new URL(req.url, "http://localhost");
      const codes = (url.searchParams.get("codes") ?? "")
        .split(",")
        .filter((c) => /^\d{6}$/.test(c));
      const snap = subs.snapshotForCodes(codes); // new method
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ quotes: snap }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const wss = new WebSocketServer({ noServer: true });

  httpServer.on("upgrade", async (req, socket, head) => {
    const auth = await validateSessionCookie(prisma, req.headers.cookie);
    if (!auth) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    if (!auth.permissions.includes("realtime:read")) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      (ws as AuthedSocket).userId = auth.userId;
      (ws as AuthedSocket).username = auth.username;
      wss.emit("connection", ws, req);
    });
  });

  wss.on("connection", (ws: WebSocket) => {
    const authed = ws as AuthedSocket;
    subs.addClient(ws);
    log.info(`user ${authed.userId} (${authed.username}) connected`);

    send(ws, statusMessage());
    const snapshot = subs.snapshotForClient(ws);
    send(ws, { type: "snapshot", quotes: snapshot });

    ws.on("message", (raw) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        send(ws, { type: "error", message: "invalid json" });
        return;
      }
      if (msg.action === "subscribe") subs.subscribe(ws, msg.codes);
      else if (msg.action === "unsubscribe") subs.unsubscribe(ws, msg.codes);
    });

    ws.on("close", () => {
      subs.removeClient(ws);
      log.info(`user ${authed.userId} disconnected`);
    });
  });

  // Push a status refresh every 60s so off-hours clients learn about state changes
  const statusInterval = setInterval(() => {
    const status = statusMessage();
    for (const ws of wss.clients) send(ws, status);
  }, 60_000);

  httpServer.listen(PORT, () => log.info(`listening on :${PORT}`));

  const shutdown = async () => {
    log.info("shutting down");
    clearInterval(statusInterval);
    bridge.stop();
    wss.close();
    httpServer.close();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((e) => {
  console.error("[realtime] fatal:", e);
  process.exit(1);
});
