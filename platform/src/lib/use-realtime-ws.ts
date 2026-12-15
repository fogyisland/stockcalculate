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
  const onMessageRef = useRef(onMessage);
  const onAuthFailedRef = useRef(onAuthFailed);
  onMessageRef.current = onMessage;
  onAuthFailedRef.current = onAuthFailed;

  useEffect(() => {
    mountedRef.current = true;
    let checkingAuth = false;

    const verifySession = async (): Promise<boolean> => {
      try {
        const response = await fetch("/api/auth/me", { credentials: "same-origin" });
        if (response.status === 401) {
          onAuthFailedRef.current?.();
          return true;
        }
        if (response.ok) {
          const payload = (await response.json()) as { user?: unknown };
          if (!payload.user) {
            onAuthFailedRef.current?.();
            return true;
          }
        }
      } catch (err) {
        console.warn("verify realtime session failed:", err);
      }
      return false;
    };

    const scheduleReconnect = () => {
      if (!mountedRef.current) return;
      setStatus("reconnecting");
      const delay = BACKOFF_MS[Math.min(attemptRef.current, BACKOFF_MS.length - 1)];
      attemptRef.current += 1;
      reconnectTimer.current = setTimeout(connect, delay);
    };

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
          onMessageRef.current(msg);
        } catch (err) {
          console.warn("invalid realtime message:", err);
        }
      };
      ws.onclose = (ev) => {
        if (!mountedRef.current) return;
        if (ev.code === 4401) {
          setStatus("closed");
          onAuthFailedRef.current?.();
          return;
        }
        // 1006 covers both an expired session (HTTP 401 before upgrade) and a
        // transient network/server outage. Only redirect when the session is
        // really gone; otherwise keep reconnecting with backoff.
        if (ev.code === 1006 && onAuthFailedRef.current && !checkingAuth) {
          checkingAuth = true;
          void verifySession()
            .then((isUnauthorized) => {
              checkingAuth = false;
              if (!mountedRef.current) return;
              if (isUnauthorized) {
                setStatus("closed");
                return;
              }
              scheduleReconnect();
            })
            .catch((err) => {
              checkingAuth = false;
              console.warn("verify realtime session failed:", err);
              scheduleReconnect();
            });
          return;
        }
        scheduleReconnect();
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
  }, [url]);

  const send = (msg: ClientMessage) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  };

  return { status, send };
}