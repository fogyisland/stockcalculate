#!/usr/bin/env python3
"""Batch-fetch adjust factors for all stocks with daily data.

Usage: python scripts/batch_fetch_adjust_factors.py [limit]
  - limit: optional int to cap number of stocks processed (default: all)
  - already-fetched factors are skipped (idempotent restart)

Reads daily/*.parquet filenames to enumerate codes, processes each via the
single-stock fetch logic, logs progress to /tmp/batch_adjust.log.
"""
import sys
import time
from pathlib import Path

import baostock as bs
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from net_proxy import configure_network  # noqa: E402


DATA_DIR = Path("data")
DAILY_DIR = DATA_DIR / "daily"
ADJ_DIR = DATA_DIR / "adjust_factors"
ADJ_DIR.mkdir(parents=True, exist_ok=True)
STOCK_LIST = DATA_DIR / "stock_list.parquet"


def list_codes() -> list[str]:
    """All codes that have daily parquet files (excluding _progress)."""
    codes = []
    for p in DAILY_DIR.glob("*.parquet"):
        name = p.stem
        if name.startswith("_"):
            continue
        if len(name) == 6 and name.isdigit():
            codes.append(name)
    return sorted(set(codes))


def _load_market_map() -> dict[str, str]:
    if not STOCK_LIST.is_file():
        return {}
    df = pd.read_parquet(STOCK_LIST, columns=["code", "market"])
    out: dict[str, str] = {}
    for _, row in df.iterrows():
        c = str(row["code"]).zfill(6)
        m = row["market"]
        if m == "上交所":
            out[c] = "sh"
        elif m == "深交所":
            out[c] = "sz"
        elif m == "北交所":
            out[c] = "bj"
    return out


def market_for(code: str, market_map: dict[str, str] | None = None) -> str:
    if market_map and code in market_map:
        return market_map[code]
    # fallback heuristic
    if code.startswith(("60", "68", "90", "11", "13", "5")):
        return "sh"
    if code.startswith(("00", "30", "20")):
        return "sz"
    if code.startswith(("43", "83", "87", "92")):
        return "bj"
    return "sh"


def fetch_one(lg, code: str, market_map: dict[str, str] | None = None) -> tuple[bool, str]:
    out_file = ADJ_DIR / f"{code}.parquet"
    if out_file.exists():
        return True, "skip"
    full = f"{market_for(code, market_map)}.{code}"
    rs = bs.query_adjust_factor(code=full)
    if rs.error_code != "0":
        return False, f"query error: {rs.error_msg}"
    rows = []
    while rs.error_code == "0" and rs.next():
        rows.append(rs.get_row_data())
    if not rows:
        return False, "no data"
    df = pd.DataFrame(rows, columns=rs.fields)
    df = df.rename(columns={"adjustFactor": "factor"})
    df["factor"] = pd.to_numeric(df["factor"], errors="coerce")
    df = df[["dividOperateDate", "factor"]].rename(columns={"dividOperateDate": "date"})
    df["date"] = pd.to_datetime(df["date"]).dt.strftime("%Y-%m-%d")
    df = df.dropna()
    df.to_parquet(out_file, index=False)
    return True, f"wrote {len(df)} rows"


def main():
    limit = int(sys.argv[1]) if len(sys.argv) > 1 else None
    codes = list_codes()
    if limit:
        codes = codes[:limit]
    print(f"target: {len(codes)} stocks", flush=True)

    configure_network("batch-adjust-factors")
    lg = bs.login()
    if lg.error_code != "0":
        print(f"login failed: {lg.error_msg}", file=sys.stderr, flush=True)
        sys.exit(2)

    market_map = _load_market_map()
    ok = skip = fail = 0
    failures = []
    t0 = time.time()
    for i, code in enumerate(codes, 1):
        try:
            success, msg = fetch_one(lg, code, market_map)
            if success and msg == "skip":
                skip += 1
            elif success:
                ok += 1
            else:
                fail += 1
                failures.append((code, msg))
        except Exception as e:
            fail += 1
            failures.append((code, f"exception: {e}"))

        if i % 50 == 0 or i == len(codes):
            elapsed = time.time() - t0
            rate = i / elapsed if elapsed > 0 else 0
            print(
                f"[{i}/{len(codes)}] ok={ok} skip={skip} fail={fail} "
                f"elapsed={elapsed:.1f}s rate={rate:.1f}/s",
                flush=True,
            )

    bs.logout()
    print(f"\nfinal: ok={ok} skip={skip} fail={fail}", flush=True)
    if failures:
        print("failures:", flush=True)
        for code, msg in failures[:20]:
            print(f"  {code}: {msg}", flush=True)


if __name__ == "__main__":
    main()