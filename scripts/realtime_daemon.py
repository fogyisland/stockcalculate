#!/usr/bin/env python3
"""akshare-backed realtime quote daemon.

Listens on ws://localhost:8765. Holds an akshare hot instance. Every 3s during
A-share trading hours, polls stock_zh_a_spot_em() and pushes updates for any
codes that some client has subscribed to.

Schema is defined in realtime_protocol. WS messages are JSON; one message
per direction at a time.

Run: python scripts/realtime_daemon.py
"""
from __future__ import annotations

import asyncio
import json
import logging
import sys
from datetime import datetime
from pathlib import Path
from typing import Any

import akshare as ak
import pandas as pd
import websockets
from websockets.asyncio.server import serve, ServerConnection

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from net_proxy import configure_network  # noqa: E402

from realtime_protocol import (
    AKSHARE_COL_MAP,
    POLL_INTERVAL_SECONDS,
    SHANGHAI,
    WS_HOST,
    WS_PORT,
    is_trading_time,
    now_shanghai_ms,
    quote_to_dict,
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(message)s",
)
log = logging.getLogger("realtime-daemon")


class QuoteDaemon:
    """Maintains a global subscription set and a last-snapshot cache.

    Thread model: single asyncio loop. akshare calls are blocking, so we run
    them in a thread executor to keep the WS handler responsive.
    """

    def __init__(self) -> None:
        self.subscriptions: set[str] = set()
        self.clients: set[ServerConnection] = set()
        self.last_snapshot: dict[str, dict] = {}
        self._poll_lock = asyncio.Lock()

    # ── subscription mgmt ────────────────────────────────────────────────

    def add(self, codes: list[str]) -> None:
        for c in codes:
            self.subscriptions.add(str(c))

    def remove(self, codes: list[str]) -> None:
        for c in codes:
            self.subscriptions.discard(str(c))

    # ── akshare polling ──────────────────────────────────────────────────

    async def _poll_once(self) -> dict[str, dict]:
        """Fetch akshare spot, filter to subscribed codes, return {code: Quote}.

        Retries up to 3 times on akshare failure (1s between attempts). After
        3 failures, raises and lets poll_loop skip this tick.
        """
        loop = asyncio.get_running_loop()
        last_err: Exception | None = None
        df: pd.DataFrame | None = None
        for attempt in range(3):
            try:
                df = await loop.run_in_executor(None, ak.stock_zh_a_spot_em)
                break
            except Exception as e:
                last_err = e
                log.warning("akshare poll attempt %d/3 failed: %s", attempt + 1, e)
                if attempt < 2:
                    await asyncio.sleep(1.0)
        if df is None:
            raise RuntimeError(f"akshare failed after 3 attempts: {last_err}")

        # Map Chinese column names to wire field names
        df = df.rename(columns=AKSHARE_COL_MAP)
        # Keep only needed columns that exist
        keep = [c for c in AKSHARE_COL_MAP.values() if c in df.columns]
        df = df[keep]
        # Filter to subscribed codes; skip empty frame
        if not self.subscriptions:
            return {}
        df = df[df["code"].isin(self.subscriptions)]
        ts = now_shanghai_ms()
        out: dict[str, dict] = {}
        for _, row in df.iterrows():
            row_dict = {k: row[k] for k in keep}
            try:
                out[row["code"]] = quote_to_dict(row_dict, ts)
            except (KeyError, ValueError, TypeError) as e:
                log.warning("skip bad row %s: %s", row.get("code"), e)
        return out

    async def poll_loop(self) -> None:
        """Single poller task — every POLL_INTERVAL_SECONDS, push update."""
        while True:
            try:
                if is_trading_time():
                    async with self._poll_lock:
                        quotes = await self._poll_once()
                    if quotes:
                        self.last_snapshot.update(quotes)
                        await self._broadcast({"type": "update", "quotes": quotes})
                else:
                    # Off-hours: nothing to push. Status message every minute is enough.
                    pass
            except Exception as e:
                log.exception("poll failed: %s", e)
            await asyncio.sleep(POLL_INTERVAL_SECONDS)

    # ── broadcast ────────────────────────────────────────────────────────

    async def _broadcast(self, msg: dict[str, Any]) -> None:
        if not self.clients:
            return
        data = json.dumps(msg, ensure_ascii=False)
        await asyncio.gather(
            *(self._safe_send(c, data) for c in list(self.clients)),
            return_exceptions=True,
        )

    @staticmethod
    async def _safe_send(client: ServerConnection, data: str) -> None:
        try:
            await client.send(data)
        except websockets.exceptions.ConnectionClosed:
            pass

    # ── WS handler ───────────────────────────────────────────────────────

    async def handle(self, ws: ServerConnection) -> None:
        self.clients.add(ws)
        log.info("client connected (%d total)", len(self.clients))
        try:
            # Send initial snapshot + status
            await ws.send(json.dumps({
                "type": "snapshot",
                "quotes": self.last_snapshot,
            }, ensure_ascii=False))
            await ws.send(json.dumps({
                "type": "status",
                "trading": is_trading_time(),
                "serverTime": datetime.now(SHANGHAI).strftime("%Y-%m-%dT%H:%M:%S%z"),
                "reason": None if is_trading_time() else "非交易时段",
            }, ensure_ascii=False))

            async for raw in ws:
                try:
                    msg = json.loads(raw)
                except json.JSONDecodeError:
                    await ws.send(json.dumps({"type": "error", "message": "invalid json"}))
                    continue
                action = msg.get("action")
                codes = msg.get("codes") or []
                if not isinstance(codes, list):
                    await ws.send(json.dumps({"type": "error", "message": "codes must be list"}))
                    continue
                if action == "set":
                    # Replace the entire subscription set (used by Node bridge for sync)
                    self.subscriptions = {str(c) for c in codes}
                elif action in ("add", "subscribe"):
                    self.add(codes)
                elif action in ("remove", "unsubscribe"):
                    self.remove(codes)
                else:
                    await ws.send(json.dumps({"type": "error", "message": f"unknown action: {action}"}))
        except websockets.exceptions.ConnectionClosed:
            pass
        finally:
            self.clients.discard(ws)
            log.info("client disconnected (%d left)", len(self.clients))


async def main() -> None:
    configure_network("realtime-daemon")
    daemon = QuoteDaemon()
    async with serve(daemon.handle, WS_HOST, WS_PORT):
        log.info("daemon listening on ws://%s:%d", WS_HOST, WS_PORT)
        await daemon.poll_loop()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        log.info("shutting down")