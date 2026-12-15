/**
 * Persistent WS client to the Python akshare daemon.
 * Reconnects every 10s on disconnect. Pushes subscription set on connect +
 * whenever it changes.
 */
import WebSocket from "ws";
import type { ClientMessage, ServerMessage } from "./types";

const PYTHON_WS_URL_DEFAULT = "ws://localhost:8765";
const RECONNECT_DELAY_MS = 10_000;

function resolvePythonWsUrl(): string {
  const configured = process.env.PYTHON_WS_URL?.trim();
  return configured && configured.length > 0 ? configured : PYTHON_WS_URL_DEFAULT;
}

export type QuoteHandler = (msg: ServerMessage) => void;

export class PythonBridge {
  private ws: WebSocket | null = null;
  private subscriptions = new Set<string>();
  private handlers: QuoteHandler[] = [];
  private reconnectTimer: NodeJS.Timeout | null = null;

  onQuote(h: QuoteHandler): void {
    this.handlers.push(h);
  }

  start(): void {
    this.connect();
  }

  stop(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  setSubscriptions(codes: Set<string>): void {
    this.subscriptions = new Set(codes);
    this.sendIfOpen({ action: "set", codes: Array.from(codes) });
  }

  private connect(): void {
    try {
      this.ws = new WebSocket(resolvePythonWsUrl());
    } catch (e) {
      console.warn("[python-bridge] failed to construct WS:", e);
      this.scheduleReconnect();
      return;
    }
    this.ws.on("open", () => {
      console.log("[python-bridge] connected");
      this.sendIfOpen({ action: "set", codes: Array.from(this.subscriptions) });
    });
    this.ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as ServerMessage;
        for (const h of this.handlers) h(msg);
      } catch (e) {
        console.warn("[python-bridge] bad message:", e);
      }
    });
    this.ws.on("close", () => {
      console.warn("[python-bridge] disconnected, will retry in 10s");
      this.ws = null;
      this.scheduleReconnect();
    });
    this.ws.on("error", (e) => {
      console.warn("[python-bridge] error:", e.message);
    });
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, RECONNECT_DELAY_MS);
  }

  private sendIfOpen(msg: ClientMessage | { action: "set"; codes: string[] }): void {
    if (this.ws && this.ws.readyState === this.ws.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }
}
