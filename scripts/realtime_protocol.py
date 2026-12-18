"""Shared protocol constants for realtime daemon.

Single source of truth for the WS message schema used between Python daemon
and Node WS bridge (and ultimately browser clients).
"""
from __future__ import annotations

from datetime import datetime
import math
import os
from typing import Any
from zoneinfo import ZoneInfo

WS_HOST = os.environ.get("REALTIME_WS_HOST", "127.0.0.1")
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


def _finite_float(val: Any, field: str) -> float:
    f = float(val)
    if not math.isfinite(f):
        raise ValueError(f"non-finite {field}: {val!r}")
    return f


def quote_to_dict(row: dict, timestamp_ms: int) -> dict:
    """Convert a single akshare row dict to the wire-format Quote."""
    vol = float(row["volume"])
    if not math.isfinite(vol):
        raise ValueError(f"non-finite volume: {row['volume']!r}")
    return {
        "code": str(row["code"]),
        "name": str(row["name"]),
        "price": _finite_float(row["price"], "price"),
        "open": _finite_float(row["open"], "open"),
        "high": _finite_float(row["high"], "high"),
        "low": _finite_float(row["low"], "low"),
        "prev_close": _finite_float(row["prev_close"], "prev_close"),
        "volume": int(vol),
        "amount": _finite_float(row["amount"], "amount"),
        "timestamp": timestamp_ms,
    }


SHANGHAI = ZoneInfo("Asia/Shanghai")

# Major A-share market closure dates (YYYY-MM-DD). Extendable via
# STOCK_HOLIDAYS="YYYY-MM-DD,YYYY-MM-DD".
CN_MARKET_HOLIDAYS: set[str] = {
    "2026-01-01", "2026-01-02",
    "2026-02-16", "2026-02-17", "2026-02-18", "2026-02-19", "2026-02-20", "2026-02-23",
    "2026-04-06", "2026-05-01", "2026-05-04", "2026-05-05",
    "2026-06-19", "2026-09-25",
    "2026-10-01", "2026-10-02", "2026-10-05", "2026-10-06", "2026-10-07",
}
_extra_holidays = os.environ.get("STOCK_HOLIDAYS", "")
if _extra_holidays:
    CN_MARKET_HOLIDAYS.update(h.strip() for h in _extra_holidays.split(",") if h.strip())


def is_trading_time(now: datetime | None = None) -> bool:
    """True if `now` (default: current Shanghai time) is in A-share trading hours.

    Mon-Fri 9:30-11:30 / 13:00-15:00, excluding configured A-share holidays.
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
    if now.strftime("%Y-%m-%d") in CN_MARKET_HOLIDAYS:
        return False

    minutes = now.hour * 60 + now.minute
    morning = 9 * 60 + 30 <= minutes <= 11 * 60 + 30
    afternoon = 13 * 60 <= minutes <= 15 * 60
    return morning or afternoon


def now_shanghai_ms() -> int:
    """Current Shanghai time as ms epoch — what we stamp on every quote."""
    return int(datetime.now(SHANGHAI).timestamp() * 1000)