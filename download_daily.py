"""下载全市场 A 股日线数据。"""

import os
from pathlib import Path
import socket
import time
import pandas as pd
import baostock as bs

from net_proxy import configure_network


ROOT = Path("data")
LIST_PATH = ROOT / "stock_list.parquet"
DAILY_DIR = ROOT / "daily"
LOG_PATH = DAILY_DIR / "_download.log"
PROGRESS_PATH = DAILY_DIR / "_progress.parquet"

START_DATE = "2000-01-01"
FIELDS = "date,code,open,high,low,close,volume,amount,adjustflag,turn,peTTM,pbMRQ,psTTM,pcfNcfTTM,isST"


def code_to_bs(code: str) -> str:
    code = str(code).zfill(6)
    if code.startswith(("60", "68", "90", "11", "13")):
        return f"sh.{code}"
    if code.startswith(("00", "30", "20")):
        return f"sz.{code}"
    if code.startswith(("43", "83", "87", "88")):
        return f"bj.{code}"
    return f"sz.{code}"


def fetch_one(code: str, start: str) -> pd.DataFrame:
    bs_code = code_to_bs(code)
    rs = bs.query_history_k_data_plus(
        bs_code,
        FIELDS,
        start_date=start,
        end_date="2030-12-31",
        frequency="d",
        adjustflag="3",
    )
    rows = []
    while rs.error_code == "0" and rs.next():
        rows.append(rs.get_row_data())
    return pd.DataFrame(rows, columns=rs.fields)


def load_progress() -> pd.DataFrame:
    if PROGRESS_PATH.exists():
        return pd.read_parquet(PROGRESS_PATH)
    return pd.DataFrame(columns=["code", "last_date", "rows"])


def save_progress(progress: pd.DataFrame) -> None:
    tmp = PROGRESS_PATH.with_suffix(".parquet.tmp")
    progress.to_parquet(tmp, index=False)
    os.replace(tmp, PROGRESS_PATH)


def load_codes() -> list[str]:
    df = pd.read_parquet(LIST_PATH)
    return df["code"].astype(str).str.zfill(6).tolist()


def append_log(text: str) -> None:
    line = f"{time.strftime('%Y-%m-%d %H:%M:%S')} {text}"
    print(line)
    with LOG_PATH.open("a", encoding="utf-8") as f:
        f.write(line + "\n")


def main() -> None:
    DAILY_DIR.mkdir(parents=True, exist_ok=True)
    socket.setdefaulttimeout(20)
    configure_network("download-daily")
    lg = bs.login()
    if lg.error_code != "0":
        raise RuntimeError(f"baostock login failed: {lg.error_msg}")
    progress = load_progress()
    dirty = 0
    try:
        codes = load_codes()
        done = set(progress["code"].astype(str).str.zfill(6))
        append_log(f"start, total={len(codes)}, done={len(done)}")

        for i, code in enumerate(codes, 1):
            if code in done:
                continue
            try:
                df = fetch_one(code, START_DATE)
            except Exception as e:  # noqa: BLE001
                append_log(f"FAIL {code}: {e}")
                time.sleep(2)
                continue

            if df.empty:
                progress.loc[len(progress)] = [code, pd.NaT, 0]
                dirty += 1
                if dirty >= 50:
                    save_progress(progress)
                    dirty = 0
                continue

            df["date"] = pd.to_datetime(df["date"])
            for c in ["open", "high", "low", "close", "volume", "amount", "turn", "peTTM", "pbMRQ", "psTTM", "pcfNcfTTM"]:
                if c in df.columns:
                    df[c] = pd.to_numeric(df[c], errors="coerce")
            df["isST"] = df["isST"].astype(int) if "isST" in df.columns else 0
            out_path = DAILY_DIR / f"{code}.parquet"
            tmp_path = out_path.with_suffix(".parquet.tmp")
            df.to_parquet(tmp_path, index=False)
            os.replace(tmp_path, out_path)

            last_date = df["date"].max()
            progress.loc[len(progress)] = [code, last_date, len(df)]
            dirty += 1
            if dirty >= 50:
                save_progress(progress)
                dirty = 0
            append_log(f"{i}/{len(codes)} {code} rows={len(df)} last={last_date.date()}")
            time.sleep(0.2)

        append_log("done")
    finally:
        if dirty > 0:
            save_progress(progress)
        bs.logout()


if __name__ == "__main__":
    main()
