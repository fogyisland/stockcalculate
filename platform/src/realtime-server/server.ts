/**
 * Realtime WS bridge server. Runs on port 9002.
 *
 * Responsibilities (this task: skeleton + auth only):
 *   - HTTP server with WS upgrade
 *   - Validate session cookie + permissions before upgrade accepted
 *   - Stub: accepts subscribe/unsubscribe, echoes nothing yet
 *
 * Task 4 adds: subscription manager, Python bridge, fan-out.
 */
import http from "http";
import { PrismaClient } from "@prisma/client";
import { WebSocketServer, type WebSocket } from "ws";
import { validateSessionCookie } from "./auth";
import type { ClientMessage, ServerMessage } from "./types";

const PORT = Number(process.env.REALTIME_PORT ?? 9002);

const log = {
  info: (msg: string) => console.log(`[realtime] ${msg}`),
  warn: (msg: string) => console.warn(`[realtime] ${msg}`),
};

interface AuthedSocket extends WebSocket {
  userId: number;
  username: string;
}

function send(ws: WebSocket, msg: ServerMessage): void {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

async function main(): Promise<void> {
  const prisma = new PrismaClient();
  const httpServer = http.createServer((req, res) => {
    // Health check endpoint for the dev startup probe
    if (req.url === "/healthz") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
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
    send(ws, {
      type: "status",
      trading: false, // Task 4 wires the real isTradingTime call
      serverTime: new Date().toISOString(),
      reason: "skeleton — Task 3",
    });

    ws.on("message", (raw) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        send(ws, { type: "error", message: "invalid json" });
        return;
      }
      if (msg.action === "subscribe" || msg.action === "unsubscribe") {
        // Task 4 will route these to the subscription manager.
        // For now, just ack.
        log.info(`user ${authed.userId} (${authed.username}) ${msg.action} ${msg.codes.length} codes`);
      }
    });

    ws.on("close", () => {
      log.info(`user ${authed.userId} disconnected`);
    });
  });

  httpServer.listen(PORT, () => {
    log.info(`realtime-server listening on :${PORT}`);
  });

  // Graceful shutdown on SIGINT/SIGTERM
  const shutdown = async () => {
    log.info("shutting down");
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
