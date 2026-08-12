"use client";
import { useEffect, useRef, useState } from "react";
import type { ClientMessage, ServerMessage } from "@/realtime-server/types";

type Status = "connecting" | "open" | "reconnecting" | "closed";

interface Options {
  url: string;
  onMessage: (msg: ServerMessage) => void;
  /** Called when the WS closes with code 1006/4401 (auth failure). Used to
   *  redirect to /login. If omitted, the hook silently reconnects. */
  onAuthFailed?: () => void;
}

const BACKOFF_MS = [1000, 2000, 4000, 8000, 30000];

export function useRealtimeWs({ url, onMessage, onAuthFailed }: Options): {
  status: Status;
  send: (msg: ClientMessage) => void;
} {
  const [status, setStatus] = useState<Status>("connecting");
  const wsRef = useRef<WebSocket | null>(null);
  const attemptRef = useRef(0);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;

    const connect = () => {
      if (!mountedRef.current) return;
      setStatus(attemptRef.current === 0 ? "connecting" : "reconnecting");

      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        attemptRef.current = 0;
        setStatus("open");
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as ServerMessage;
          onMessage(msg);
        } catch {
          /* ignore */
        }
      };
      ws.onclose = (ev) => {
        if (!mountedRef.current) return;
        // Auth failure: cookie expired or revoked. Don't reconnect; let the
        // caller redirect to /login. Node WS bridge uses HTTP 401 close (1006).
        if ((ev.code === 1006 || ev.code === 4401) && onAuthFailed) {
          setStatus("closed");
          onAuthFailed();
          return;
        }
        setStatus("reconnecting");
        const delay = BACKOFF_MS[Math.min(attemptRef.current, BACKOFF_MS.length - 1)];
        attemptRef.current += 1;
        reconnectTimer.current = setTimeout(connect, delay);
      };
      ws.onerror = () => {
        ws.close();
      };
    };

    connect();

    return () => {
      mountedRef.current = false;
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
      wsRef.current?.close();
    };
  }, [url, onMessage, onAuthFailed]);

  const send = (msg: ClientMessage) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  };

  return { status, send };
}