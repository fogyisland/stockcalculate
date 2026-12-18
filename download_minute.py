"""下载指定股票 5 分钟线并生成 10 分钟线。"""

import os
from pathlib import Path
import time
import pandas as pd
import akshare as ak

from net_proxy import configure_network


ROOT = Path("data")
LIST_PATH = ROOT / "stock_list.parquet"
MINUTE_DIR = ROOT / "minute_5m"
MINUTE_10M_DIR = ROOT / "minute_10m"
LOG_PATH = MINUTE_DIR / "_download.log"
PROGRESS_PATH = MINUTE_DIR / "_progress.parquet"

DEFAULT_CODES = [
    "600000", "600519", "601318", "600036", "000001",
    "000002", "000333", "000858", "300750", "002594",
]
END_DATE = pd.Timestamp.today().strftime("%Y-%m-%d")
START_DATE = (pd.Timestamp.today() - pd.DateOffset(years=1)).strftime("%Y-%m-%d")


def code_to_sina(code: str) -> str:
    code = str(code).zfill(6)
    if code.startswith(("60", "68", "90", "11", "13")):
        return f"sh{code}"
    return f"sz{code}"


def fetch_one(code: str) -> pd.DataFrame:
    sina_code = code_to_sina(code)
    df = ak.stock_zh_a_minute(
        symbol=sina_code,
        period="5",
        adjust="",
    )
    return df


def resample_10m(df: pd.DataFrame) -> pd.DataFrame:
    if df.empty:
        return df
    df = df.copy()
    # akshare returns every column as object dtype (strings). The agg dict below
    # would then run string ops: "sum" concatenates instead of adding, and
    # "max"/"min" compare lexicographically ("10.020" < "9.990"). Coerce first.
    for col in ("open", "high", "low", "close", "volume", "amount"):
        df[col] = pd.to_numeric(df[col], errors="coerce")
    df = df.dropna(subset=["open", "high", "low", "close", "volume", "amount"])
    df["datetime"] = pd.to_datetime(df["day"])
    df = df.set_index("datetime").sort_index()

    am = df.between_time("09:30", "11:30")
    pm = df.between_time("13:00", "15:00")
    parts = []
    for part in (am, pm):
        agg = part.resample("10min", origin="start").agg({
            "open": "first",
            "high": "max",
            "low": "min",
            "close": "last",
            "volume": "sum",
            "amount": "sum",
        }).dropna()
        agg = agg.reset_index().rename(columns={"datetime": "day"})
        agg["day"] = agg["day"].dt.strftime("%Y-%m-%d %H:%M:%S")
        parts.append(agg)
    out = pd.concat(parts) if parts else pd.DataFrame()
    return out


def load_progress() -> pd.DataFrame:
    if PROGRESS_PATH.exists():
        return pd.read_parquet(PROGRESS_PATH)
    return pd.DataFrame(columns=["code", "rows_5m", "rows_10m"])


def save_progress(progress: pd.DataFrame) -> None:
    tmp = PROGRESS_PATH.with_suffix(".parquet.tmp")
    progress.to_parquet(tmp, index=False)
    os.replace(tmp, PROGRESS_PATH)


def load_codes() -> list[str]:
    return DEFAULT_CODES


def append_log(text: str) -> None:
    line = f"{time.strftime('%Y-%m-%d %H:%M:%S')} {text}"
    print(line)
    with LOG_PATH.open("a", encoding="utf-8") as f:
        f.write(line + "\n")


def main() -> None:
    configure_network("download-minute")
    MINUTE_DIR.mkdir(parents=True, exist_ok=True)
    codes = load_codes()
    progress = load_progress()
    done = set(progress["code"].astype(str).str.zfill(6))
    append_log(f"start, total={len(codes)}, done={len(done)}")
    dirty = 0

    try:
        for i, code in enumerate(codes, 1):
            if code in done:
                continue
            try:
                df5 = fetch_one(code)
            except Exception as e:  # noqa: BLE001
                append_log(f"FAIL {code}: {e}")
                time.sleep(3)
                continue

            if df5.empty:
                append_log(f"EMPTY {code}")
                progress.loc[len(progress)] = [code, 0, 0]
                dirty += 1
                if dirty >= 20:
                    save_progress(progress)
                    dirty = 0
                continue

            out5 = MINUTE_DIR / f"{code}_5m.parquet"
            tmp5 = out5.with_suffix(".parquet.tmp")
            df5.to_parquet(tmp5, index=False)
            os.replace(tmp5, out5)

            df10 = resample_10m(df5)
            if not df10.empty:
                MINUTE_10M_DIR.mkdir(parents=True, exist_ok=True)
                out10 = MINUTE_10M_DIR / f"{code}_10m.parquet"
                tmp10 = out10.with_suffix(".parquet.tmp")
                df10.to_parquet(tmp10, index=False)
                os.replace(tmp10, out10)
            progress.loc[len(progress)] = [code, len(df5), len(df10)]
            dirty += 1
            if dirty >= 20:
                save_progress(progress)
                dirty = 0
            append_log(f"{i}/{len(codes)} {code} 5m={len(df5)} 10m={len(df10)}")
            time.sleep(1)

        append_log("done")
    finally:
        if dirty > 0:
            save_progress(progress)


if __name__ == "__main__":
    main()
