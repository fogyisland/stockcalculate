/**
 * Unified HTTP entrypoint: Next.js pages/APIs and the realtime WS bridge share
 * one port (default 9001). Realtime is mounted under virtual directories:
 *   - ws://<host>:9001/realtime/ws               (WebSocket)
 *   - http://<host>:9001/realtime/bridge/snapshot (internal bridge snapshot)
 *   - http://<host>:9001/realtime/bridge/healthz  (health probe)
 *
 * 说明：9002 被同机其他项目（E:\ToolDevelop\Stockbouns）的 Next 应用占用，
 * 因此不再单独开实时端口，所有页面与服务统一走 PORT（默认 9001）。
 */
import { createServer } from "http";
import { parse } from "url";

const isProd =
  process.argv.includes("--prod") || process.env.NODE_ENV === "production";
const dev = !isProd;
Object.assign(process.env, { NODE_ENV: dev ? "development" : "production" });

const port = Number(process.env.PORT ?? 9001);
const hostname = process.env.HOST ?? "0.0.0.0";

function describeError(err: unknown): string {
  return err instanceof Error ? err.stack ?? err.message : String(err);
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
