/**
 * Shared WS message types. Kept in sync with scripts/realtime_protocol.py.
 * Browser clients also use these via /api/realtime/snapshot.
 */
import type { DaemonRunStats } from "../lib/realtime-daemon-types";

export interface Quote {
  code: string;
  name: string;
  price: number;
  open: number;
  high: number;
  low: number;
  prev_close: number;
  volume: number;
  amount: number;
  timestamp: number;
}

export type ClientMessage =
  | { action: "subscribe"; codes: string[] }
  | { action: "unsubscribe"; codes: string[] };

export type ServerMessage =
  | { type: "snapshot"; quotes: Record<string, Quote> }
  | { type: "update"; quotes: Record<string, Quote> }
  | { type: "status"; trading: boolean; serverTime: string; reason: string | null }
  | { type: "stats"; stats: DaemonRunStats }
  | { type: "error"; message: string };
