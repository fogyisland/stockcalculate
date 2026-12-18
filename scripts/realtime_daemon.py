#!/usr/bin/env python3
"""akshare-backed realtime quote daemon.

Listens on ws://localhost:8765. Holds an akshare hot instance. Polls
stock_zh_a_spot_em() during A-share trading hours (or always when
tradeSessionOnly is disabled) and pushes updates for subscribed codes.

Runtime config is read from the JSON file pointed to by
REALTIME_DAEMON_CONFIG (written by the web backend). It is re-read on every
tick so poll interval / trading-session flags apply without a restart.

Schema is defined in realtime_protocol. WS messages are JSON; one message
per direction at a time.

Run: python scripts/realtime_daemon.py
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import sys
import time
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
    SHANGHAI,
    WS_HOST,
    WS_PORT,
    is_trading_time,
    normalize_daemon_config,
    now_shanghai_ms,
    quote_to_dict,
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(message)s",
)
log = logging.getLogger("realtime-daemon")

STATS_BROADCAST_SECONDS = 5.0
_last_config_error: str | None = None


def load_runtime_config(path: str | None) -> dict[str, Any]:
    """Read + sanitize backend-written config; never raise on bad/missing file."""
    global _last_config_error
    if not path:
        return normalize_daemon_config({})
    try:
        with open(path, "r", encoding="utf-8") as handle:
            raw = json.load(handle)
        _last_config_error = None
        return normalize_daemon_config(raw)
    except FileNotFoundError:
        _last_config_error = None
        return normalize_daemon_config({})
    except Exception as exc:  # noqa: BLE001 - bad file must not kill the daemon
        message = f"{type(exc).__name__}: {exc}"
        if message != _last_config_error:
            _last_config_error = message
            log.warning("failed reading daemon config %s (%s); using defaults", path, message)
        return normalize_daemon_config({})


class QuoteDaemon:
    """Maintains subscription set, last snapshot cache and cumulative stats.

    Thread model: single asyncio loop. akshare calls are blocking, so we run
    them in a thread executor to keep the WS handler responsive.
    """

    def __init__(self) -> None:
        self.subscriptions: set[str] = set()
        self.clients: set[ServerConnection] = set()
        self.last_snapshot: dict[str, dict] = {}
        self._poll_lock = asyncio.Lock()

        # Cumulative stats for the current process lifetime. The Node manager
        # folds these into persisted lifetime counters across restarts.
        self.started_at = now_shanghai_ms()
        self.poll_total = 0
        self.poll_success = 0
        self.poll_failure = 0
        self.consecutive_failures = 0
        self.retry_total = 0
        self.update_messages = 0
        self.codes_pushed = 0
        self.last_poll_at: int | None = None
        self.last_success_at: int | None = None
        self.last_update_at: int | None = None
        self.last_error: str | None = None
        self.last_error_at: int | None = None
        self.poll_interval_seconds = 3.0
        self.trade_session_only = True

        self._last_stats_broadcast = 0.0

    # ── subscription mgmt ────────────────────────────────────────────────

    def add(self, codes: list[str]) -> None:
        for c in codes:
            self.subscriptions.add(str(c))

    def remove(self, codes: list[str]) -> None:
        for c in codes:
            self.subscriptions.discard(str(c))

    # ── stats ────────────────────────────────────────────────────────────

    def stats_snapshot(self) -> dict[str, Any]:
        return {
            "startedAt": self.started_at,
            "pollTotal": self.poll_total,
            "pollSuccess": self.poll_success,
            "pollFailure": self.poll_failure,
            "consecutiveFailures": self.consecutive_failures,
            "retryTotal": self.retry_total,
            "updateMessages": self.update_messages,
            "codesPushed": self.codes_pushed,
            "lastPollAt": self.last_poll_at,
            "lastSuccessAt": self.last_success_at,
            "lastUpdateAt": self.last_update_at,
            "lastError": self.last_error,
            "lastErrorAt": self.last_error_at,
            "subscriptionCount": len(self.subscriptions),
            "clientCount": len(self.clients),
            "trading": is_trading_time(),
            "pollIntervalSeconds": self.poll_interval_seconds,
            "tradeSessionOnly": self.trade_session_only,
        }

    async def _broadcast_stats(self, force: bool = False) -> None:
        if not self.clients:
            return
        now = time.monotonic()
        if not force and now - self._last_stats_broadcast < STATS_BROADCAST_SECONDS:
            return
        self._last_stats_broadcast = now
        await self._broadcast({"type": "stats", "stats": self.stats_snapshot()})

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
                df = await asyncio.wait_for(
                    loop.run_in_executor(None, ak.stock_zh_a_spot_em),
                    timeout=15.0,
                )
                break
            except Exception as e:
                last_err = e
                log.warning("akshare poll attempt %d/3 failed: %s", attempt + 1, e)
                if attempt < 2:
                    self.retry_total += 1
                    await asyncio.sleep(1.0)
        if df is None:
            raise RuntimeError(f"akshare failed after 3 attempts: {last_err}")

        # Map Chinese column names to wire field names
        df = df.rename(columns=AKSHARE_COL_MAP)
        # Keep only needed columns that exist
        keep = [c for c in AKSHARE_COL_MAP.values() if c in df.columns]
        df = df[keep]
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

    async def poll_loop(self, config_path: str | None = None) -> None:
        """Single poller task: reload config each tick and push updates."""
        while True:
            cfg = load_runtime_config(config_path)
            self.poll_interval_seconds = float(cfg["pollIntervalSeconds"])
            self.trade_session_only = bool(cfg["tradeSessionOnly"])
            trading = is_trading_time()
            should_poll = bool(self.subscriptions) and (
                trading or not self.trade_session_only
            )

            if should_poll:
                self.poll_total += 1
                self.last_poll_at = now_shanghai_ms()
                try:
                    async with self._poll_lock:
                        quotes = await self._poll_once()
                    self.poll_success += 1
                    self.consecutive_failures = 0
                    self.last_success_at = now_shanghai_ms()
                    if quotes:
                        self.last_snapshot.update(quotes)
                        self.update_messages += 1
                        self.codes_pushed += len(quotes)
                        self.last_update_at = now_shanghai_ms()
                        await self._broadcast({"type": "update", "quotes": quotes})
                    await self._broadcast_stats(force=False)
                except Exception as e:  # noqa: BLE001 - keep daemon alive on any poll error
                    self.poll_failure += 1
                    self.consecutive_failures += 1
                    self.last_error = str(e)[:300]
                    self.last_error_at = now_shanghai_ms()
                    log.exception("poll failed: %s", e)
                    await self._broadcast_stats(force=True)
            else:
                await self._broadcast_stats(force=False)

            await asyncio.sleep(self.poll_interval_seconds)

    # ── broadcast ────────────────────────────────────────────────────────

    async def _broadcast(self, msg: dict[str, Any]) -> None:
        if not self.clients:
            return
        data = json.dumps(msg, ensure_ascii=False, allow_nan=False)
        await asyncio.gather(
            *(self._safe_send(c, data) for c in list(self.clients)),
            return_exceptions=True,
        )

    @staticmethod
    async def _safe_send(client: ServerConnection, data: str) -> None:
        try:
            await client.send(data)
        except websockets.exceptions.ConnectionClosed:
            log.debug("client closed before send completed")
        except Exception as e:  # noqa: BLE001
            log.warning("unexpected send error: %s", e)

    # ── WS handler ───────────────────────────────────────────────────────

    async def handle(self, ws: ServerConnection) -> None:
        self.clients.add(ws)
        log.info("client connected (%d total)", len(self.clients))
        try:
            # Send initial snapshot + status + stats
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
            await ws.send(json.dumps({
                "type": "stats",
                "stats": self.stats_snapshot(),
            }, ensure_ascii=False))

            async for raw in ws:
                try:
                    msg = json.loads(raw)
                except json.JSONDecodeError:
                    await ws.send(json.dumps({"type": "error", "message": "invalid json"}))
                    continue
                action = msg.get("action")
                if action == "stats":
                    await ws.send(json.dumps({
                        "type": "stats",
                        "stats": self.stats_snapshot(),
                    }, ensure_ascii=False))
                    continue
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
            log.debug("client connection closed")
        finally:
            self.clients.discard(ws)
            log.info("client disconnected (%d left)", len(self.clients))


async def main() -> None:
    configure_network("realtime-daemon")
    config_path = os.environ.get("REALTIME_DAEMON_CONFIG", "").strip() or None
    daemon = QuoteDaemon()
    async with serve(daemon.handle, WS_HOST, WS_PORT):
        log.info("daemon listening on ws://%s:%d", WS_HOST, WS_PORT)
        await daemon.poll_loop(config_path)


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        log.info("shutting down")
