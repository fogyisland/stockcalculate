/**
 * Per-client subscription tracker + global union for Python daemon.
 *
 * Each connected WS client has its own set of subscribed codes. The
 * SubscriptionManager maintains a global union across all clients and
 * notifies subscribers when that union changes.
 */
import type { WebSocket } from "ws";
import type { ServerMessage, Quote } from "./types";

type UpdateHandler = (quotes: Record<string, Quote>) => void;
type UnionChangeHandler = (union: Set<string>) => void;

export class SubscriptionManager {
  private perClient = new Map<WebSocket, Set<string>>();
  private union = new Set<string>();
  private updateHandlers: UpdateHandler[] = [];
  private unionChangeHandlers: UnionChangeHandler[] = [];
  /** Last received quotes per code, used to send snapshot to new clients. */
  private lastQuotes = new Map<string, Quote>();

  onUpdate(h: UpdateHandler): void {
    this.updateHandlers.push(h);
  }

  /** Called whenever the global union of subscriptions changes (after addClient,
   * removeClient, subscribe, unsubscribe). Handlers should not mutate the
   * SubscriptionManager state synchronously. */
  onUnionChange(h: UnionChangeHandler): void {
    this.unionChangeHandlers.push(h);
  }

  setLastQuotes(quotes: Record<string, Quote>): void {
    for (const [code, q] of Object.entries(quotes)) {
      this.lastQuotes.set(code, q);
    }
    for (const h of this.updateHandlers) h(quotes);
  }

  addClient(ws: WebSocket): void {
    this.perClient.set(ws, new Set());
  }

  removeClient(ws: WebSocket): void {
    const set = this.perClient.get(ws);
    this.perClient.delete(ws);
    if (set) this.recomputeUnion();
  }

  subscribe(ws: WebSocket, codes: string[]): void {
    const set = this.perClient.get(ws);
    if (!set) return;
    for (const c of codes) set.add(c);
    this.recomputeUnion();
  }

  unsubscribe(ws: WebSocket, codes: string[]): void {
    const set = this.perClient.get(ws);
    if (!set) return;
    for (const c of codes) set.delete(c);
    this.recomputeUnion();
  }

  /** For each client, compute the subset of `quotes` that client is interested
   * in and call `send(ws, { type: "update", quotes: filtered })` if non-empty. */
  forEachClientInterest(
    quotes: Record<string, Quote>,
    send: (ws: WebSocket, msg: ServerMessage) => void,
  ): void {
    for (const [ws, codes] of this.perClient) {
      const filtered: Record<string, Quote> = {};
      for (const code of Object.keys(quotes)) {
        if (codes.has(code)) filtered[code] = quotes[code];
      }
      if (Object.keys(filtered).length > 0) {
        send(ws, { type: "update", quotes: filtered });
      }
    }
  }

  snapshotForClient(ws: WebSocket): Record<string, Quote> {
    const set = this.perClient.get(ws);
    if (!set) return {};
    const out: Record<string, Quote> = {};
    for (const code of set) {
      const q = this.lastQuotes.get(code);
      if (q) out[code] = q;
    }
    return out;
  }

  /** Cached snapshot for an arbitrary set of codes (used by the HTTP /snapshot
   * endpoint). Returns only codes that have at least one cached quote. */
  snapshotForCodes(codes: string[]): Record<string, Quote> {
    const out: Record<string, Quote> = {};
    for (const code of codes) {
      const q = this.lastQuotes.get(code);
      if (q) out[code] = q;
    }
    return out;
  }

  getUnion(): Set<string> {
    return new Set(this.union);
  }

  private recomputeUnion(): void {
    const next = new Set<string>();
    for (const set of this.perClient.values()) {
      for (const c of set) next.add(c);
    }
    this.union = next;
    for (const h of this.unionChangeHandlers) h(this.union);
  }
}
