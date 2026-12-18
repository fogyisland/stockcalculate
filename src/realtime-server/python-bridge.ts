/**
 * Persistent WS client to the Python akshare daemon.
 * Reconnects with progressive backoff on disconnect. Pushes subscription set
 * on connect + whenever it changes, and tracks connection state for the
 * daemon manager's health checks.
 */
import WebSocket from "ws";
import type { DaemonBridgeInfo } from "../lib/realtime-daemon-types";
import type { ClientMessage, ServerMessage } from "./types";

const PYTHON_WS_URL_DEFAULT = "ws://localhost:8765";
const RECONNECT_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 10_000];

function resolvePythonWsUrl(): string {
  const configured = process.env.PYTHON_WS_URL?.trim();
  return configured && configured.length > 0 ? configured : PYTHON_WS_URL_DEFAULT;
}

export type QuoteHandler = (msg: ServerMessage) => void;

export class PythonBridge {
  private readonly url = resolvePythonWsUrl();
  private ws: WebSocket | null = null;
  private subscriptions = new Set<string>();
  private handlers: QuoteHandler[] = [];
  private reconnectTimer: NodeJS.Timeout | null = null;
  private connectedSince: number | null = null;
  private reconnectAttempt = 0;
  private stopped = true;

  onQuote(h: QuoteHandler): void {
    this.handlers.push(h);
  }

  start(): void {
    this.stopped = false;
    if (!this.ws && !this.reconnectTimer) this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const ws = this.ws;
    this.ws = null;
    this.connectedSince = null;
    if (ws) {
      ws.removeAllListeners();
      ws.on("error", (e) => {
        console.warn("[python-bridge] socket error after stop:", e.message);
      });
      ws.close();
    }
  }

  getStatus(): DaemonBridgeInfo {
    return {
      connected: this.ws !== null && this.ws.readyState === this.ws.OPEN,
      connectedSince: this.connectedSince,
      url: this.url,
    };
  }

  setSubscriptions(codes: Set<string>): void {
    this.subscriptions = new Set(codes);
    this.sendIfOpen({ action: "set", codes: Array.from(codes) });
  }

  private connect(): void {
    if (this.stopped) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url);
    } catch (e) {
      console.warn("[python-bridge] failed to construct WS:", e);
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.on("open", () => {
      if (this.ws !== ws) return;
      this.reconnectAttempt = 0;
      this.connectedSince = Date.now();
      console.log("[python-bridge] connected");
      this.sendIfOpen({ action: "set", codes: Array.from(this.subscriptions) });
    });
    ws.on("message", (raw) => {
      if (this.ws !== ws) return;
      try {
        const msg = JSON.parse(raw.toString()) as ServerMessage;
        for (const h of this.handlers) h(msg);
      } catch (e) {
        console.warn("[python-bridge] bad message:", e);
      }
    });
    ws.on("close", () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.connectedSince = null;
      if (this.stopped) return;
      console.warn("[python-bridge] disconnected");
      this.scheduleReconnect();
    });
    ws.on("error", (e) => {
      if (this.ws === ws) console.warn("[python-bridge] error:", e.message);
    });
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const index = Math.min(this.reconnectAttempt, RECONNECT_DELAYS_MS.length - 1);
    const delay = RECONNECT_DELAYS_MS[index];
    this.reconnectAttempt += 1;
    console.warn(`[python-bridge] reconnecting in ${delay}ms`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private sendIfOpen(msg: ClientMessage | { action: "set"; codes: string[] }): void {
    if (this.ws && this.ws.readyState === this.ws.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }
}
