"""Shared protocol constants for realtime daemon.

Single source of truth for the WS message schema used between Python daemon
and Node WS bridge (and ultimately browser clients).
"""
from __future__ import annotations

from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

WS_HOST = "0.0.0.0"
WS_PORT = 8765

POLL_INTERVAL_SECONDS = 3.0
MIN_POLL_INTERVAL_SECONDS = 1.0
MAX_POLL_INTERVAL_SECONDS = 60.0

DEFAULT_DAEMON_CONFIG = {
    "pollIntervalSeconds": POLL_INTERVAL_SECONDS,
    "tradeSessionOnly": True,
}


def normalize_daemon_config(raw: object) -> dict[str, Any]:
    """Sanitize persisted daemon config coming from the web backend.

    Unknown/invalid values fall back to defaults; polling interval is clamped
    to 1-60 seconds so a bad edit cannot spin the daemon or stall it forever.
    """
    out = dict(DEFAULT_DAEMON_CONFIG)
    if not isinstance(raw, dict):
        return out

    interval = raw.get("pollIntervalSeconds")
    if isinstance(interval, bool):
        interval = None
    if isinstance(interval, (int, float)):
        clamped = min(MAX_POLL_INTERVAL_SECONDS, max(MIN_POLL_INTERVAL_SECONDS, float(interval)))
        out["pollIntervalSeconds"] = round(clamped, 2)

    trade_only = raw.get("tradeSessionOnly")
    if isinstance(trade_only, bool):
        out["tradeSessionOnly"] = trade_only
    return out

# akshare spot DataFrame columns we read (mapped to Quote fields)
AKSHARE_COL_MAP = {
    "代码": "code",
    "名称": "name",
    "最新价": "price",
    "开盘": "open",
    "最高": "high",
    "最低": "low",
    "昨收": "prev_close",
    "成交量": "volume",
    "成交额": "amount",
}


def quote_to_dict(row: dict, timestamp_ms: int) -> dict:
    """Convert a single akshare row dict to the wire-format Quote."""
    return {
        "code": str(row["code"]),
        "name": str(row["name"]),
        "price": float(row["price"]),
        "open": float(row["open"]),
        "high": float(row["high"]),
        "low": float(row["low"]),
        "prev_close": float(row["prev_close"]),
        "volume": int(row["volume"]),
        "amount": float(row["amount"]),
        "timestamp": timestamp_ms,
    }


SHANGHAI = ZoneInfo("Asia/Shanghai")


def is_trading_time(now: datetime | None = None) -> bool:
    """True if `now` (default: current Shanghai time) is in A-share trading hours.

    Mon-Fri 9:30-11:30 / 13:00-15:00. Holidays not recognized — non-trading
    days just yield prev_close quotes from akshare, which the UI flags.
    """
    if now is None:
        now = datetime.now(SHANGHAI)
    elif now.tzinfo is None:
        now = now.replace(tzinfo=SHANGHAI)
    else:
        now = now.astimezone(SHANGHAI)

    weekday = now.weekday()  # Mon=0, ..., Sun=6
    if weekday >= 5:
        return False

    minutes = now.hour * 60 + now.minute
    morning = 9 * 60 + 30 <= minutes <= 11 * 60 + 30
    afternoon = 13 * 60 <= minutes <= 15 * 60
    return morning or afternoon


def now_shanghai_ms() -> int:
    """Current Shanghai time as ms epoch — what we stamp on every quote."""
    return int(datetime.now(SHANGHAI).timestamp() * 1000)