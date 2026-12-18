#!/usr/bin/env python3
"""BaoStock 拉取单只股票的复权因子，落盘到 data/adjust_factors/<code>.parquet

Usage: python scripts/fetch_adjust_factors.py <6-digit-code>

The script reads data/stock_list.parquet to determine the market prefix
(sh/sz/bj) and passes the full baostock code (e.g. sh.600000).
"""
import sys
from pathlib import Path

import baostock as bs
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from net_proxy import configure_network  # noqa: E402


def _full_code(code: str) -> str:
    """Look up market prefix in stock_list.parquet; default to sh if missing."""
    list_path = Path("data/stock_list.parquet")
    if list_path.exists():
        df = pd.read_parquet(list_path)
        row = df[df["code"] == code]
        if not row.empty:
            market = row.iloc[0]["market"]
            if market == "上交所":
                return f"sh.{code}"
            if market == "深交所":
                return f"sz.{code}"
            if market == "北交所":
                return f"bj.{code}"
    # Fallback heuristic: 6xxxxx / 9xxxxx -> sh, 0xxxxx / 3xxxxx -> sz, 4xxxxx/8xxxxx -> bj
    if code.startswith(("60", "68", "90", "11", "13", "5")):
        return f"sh.{code}"
    if code.startswith(("00", "30", "20")):
        return f"sz.{code}"
    if code.startswith(("43", "83", "87", "92")):
        return f"bj.{code}"
    return f"sh.{code}"


def main():
    if len(sys.argv) != 2:
        print("usage: fetch_adjust_factors.py <code>", file=sys.stderr)
        sys.exit(1)
    code = sys.argv[1]

    out_dir = Path("data/adjust_factors")
    out_dir.mkdir(parents=True, exist_ok=True)
    out_file = out_dir / f"{code}.parquet"

    if out_file.exists():
        print(f"already exists: {out_file}")
        sys.exit(0)

    full_code = _full_code(code)

    configure_network("fetch-adjust-factors")
    lg = bs.login()
    if lg.error_code != "0":
        print(f"login failed: {lg.error_msg}", file=sys.stderr)
        sys.exit(2)

    try:
        rs = bs.query_adjust_factor(code=full_code)
        if rs.error_code != "0":
            print(f"query failed: {rs.error_msg}", file=sys.stderr)
            sys.exit(3)

        rows = []
        while (rs.error_code == "0") and rs.next():
            rows.append(rs.get_row_data())
    finally:
        bs.logout()

    if not rows:
        print(f"no adjust factors for {code}", file=sys.stderr)
        sys.exit(4)

    df = pd.DataFrame(rows, columns=rs.fields)
    df = df.rename(columns={"adjustFactor": "factor"})
    df["factor"] = pd.to_numeric(df["factor"], errors="coerce")
    df = df[["dividOperateDate", "factor"]].rename(columns={"dividOperateDate": "date"})
    df["date"] = pd.to_datetime(df["date"]).dt.strftime("%Y-%m-%d")
    df = df.dropna()

    df.to_parquet(out_file, index=False)
    print(f"wrote {len(df)} rows to {out_file}")


if __name__ == "__main__":
    main()
