"""增量更新全市场 A 股日线数据（baostock）。

download_daily.py 只下载 _progress.parquet 中不存在的股票，无法补齐老股票
的新增交易日。本脚本对每只股票从本地 parquet 的最后一个交易日之后开始拉取，
追加写入数据文件，并同步更新 _progress.parquet 与 _update.log。
"""

from __future__ import annotations

import argparse
import os
import socket
import time
from datetime import datetime, timedelta
from pathlib import Path

import baostock as bs
import pandas as pd

from net_proxy import configure_network

ROOT = Path("data")
LIST_PATH = ROOT / "stock_list.parquet"
DAILY_DIR = ROOT / "daily"
PROGRESS_PATH = DAILY_DIR / "_progress.parquet"
LOG_PATH = DAILY_DIR / "_update.log"

START_DATE = "2000-01-01"
FIELDS = "date,code,open,high,low,close,volume,amount,adjustflag,turn,peTTM,pbMRQ,psTTM,pcfNcfTTM,isST"
NUMERIC_COLS = [
    "open", "high", "low", "close", "volume", "amount",
    "turn", "peTTM", "pbMRQ", "psTTM", "pcfNcfTTM",
]

# baostock 的 socket 在服务端不再应答时会无限阻塞（本项目
# inspect_daily_retry2.py 已遇到过同样问题，并加了 setdefaulttimeout）。
# 这里沿用相同思路：设置全局 socket 超时，让挂起的请求抛出异常而不是挂死。
SOCKET_TIMEOUT = 20
MAX_ATTEMPTS = 3
CHECKPOINT_EVERY = 100


class Collector:
    """负责拉取、合并、落盘以及进度统计。"""

    def __init__(self, end_date: str, sleep_seconds: float) -> None:
        self.end_date = end_date
        self.sleep_seconds = sleep_seconds
        self.updated = 0
        self.new_rows = 0
        self.failures: list[str] = []
        self.skipped = 0
        self.progress = self._load_progress()

    @staticmethod
    def _load_progress() -> pd.DataFrame:
        if PROGRESS_PATH.exists():
            return pd.read_parquet(PROGRESS_PATH)
        return pd.DataFrame(columns=["code", "last_date", "rows"])

    def log(self, text: str) -> None:
        line = f"{datetime.now().strftime('%Y-%m-%d %H:%M:%S')} {text}"
        print(line, flush=True)
        DAILY_DIR.mkdir(parents=True, exist_ok=True)
        with LOG_PATH.open("a", encoding="utf-8") as handle:
            handle.write(line + "\n")

    @staticmethod
    def code_to_bs(code: str) -> str:
        code = str(code).zfill(6)
        if code.startswith(("60", "68", "90", "11", "13")):
            return f"sh.{code}"
        if code.startswith(("00", "30", "20")):
            return f"sz.{code}"
        if code.startswith(("43", "83", "87", "88")):
            return f"bj.{code}"
        return f"sz.{code}"

    def fetch(self, code: str, start: str) -> pd.DataFrame:
        """拉取增量数据；socket 超时/服务端错误最多重试 MAX_ATTEMPTS 次。

        重连策略：每次失败后先 logout/login 重置连接，避免复用一个已经
        卡住的 socket。
        """
        bs_code = self.code_to_bs(code)
        last_exc: Exception | None = None
        for attempt in range(1, MAX_ATTEMPTS + 1):
            try:
                rs = bs.query_history_k_data_plus(
                    bs_code,
                    FIELDS,
                    start_date=start,
                    end_date=self.end_date,
                    frequency="d",
                    adjustflag="3",
                )
                if rs.error_code != "0":
                    raise RuntimeError(
                        f"baostock error {rs.error_code}: {rs.error_msg}"
                    )
                rows = []
                while rs.next():
                    rows.append(rs.get_row_data())
                return pd.DataFrame(rows, columns=rs.fields)
            except Exception as exc:  # noqa: BLE001 - retry then surface
                last_exc = exc
                self.log(
                    f"fetch {code} attempt {attempt}/{MAX_ATTEMPTS} "
                    f"failed: {type(exc).__name__}: {exc}"
                )
                self.reconnect()
                time.sleep(2 * attempt)
        raise RuntimeError(f"fetch {code} failed after {MAX_ATTEMPTS}: {last_exc}")

    @staticmethod
    def reconnect() -> None:
        try:
            bs.logout()
        except Exception:  # noqa: BLE001 - logout may fail on broken socket
            pass
        login = bs.login()
        if login.error_code != "0":
            raise RuntimeError(f"baostock re-login failed: {login.error_msg}")

    @staticmethod
    def normalize(df: pd.DataFrame) -> pd.DataFrame:
        out = df.copy()
        out["date"] = pd.to_datetime(out["date"])
        for col in NUMERIC_COLS:
            if col in out.columns:
                out[col] = pd.to_numeric(out[col], errors="coerce")
        out["isST"] = (
            pd.to_numeric(out["isST"], errors="coerce").fillna(0).astype("int64")
            if "isST" in out.columns
            else 0
        )
        return out

    @staticmethod
    def read_existing(path: Path) -> pd.DataFrame | None:
        if not path.exists():
            return None
        try:
            return pd.read_parquet(path)
        except Exception as exc:  # noqa: BLE001 - corrupt file -> re-download
            raise RuntimeError(f"failed reading {path.name}: {exc}") from exc

    def process(self, code: str) -> None:
        path = DAILY_DIR / f"{code}.parquet"
        existing = self.read_existing(path)
        if existing is not None and not existing.empty:
            # 历史文件里 isST 有 int64 / string 两种 dtype（1547 vs 1731），
            # 不统一在 concat 写盘时会被 pyarrow 拒绝，所以旧数据也要过一遍
            # normalize。
            existing = self.normalize(existing)
            last_date = pd.Timestamp(existing["date"].max())
            start = (last_date + pd.Timedelta(days=1)).strftime("%Y-%m-%d")
        else:
            existing = None
            start = START_DATE

        if start > self.end_date:
            self.skipped += 1
            return

        fresh = self.normalize(self.fetch(code, start))
        if fresh.empty:
            self.skipped += 1
            return

        if existing is not None:
            merged = pd.concat([existing, fresh], ignore_index=True)
            merged = merged.drop_duplicates(subset=["date"], keep="last")
            merged = merged.sort_values("date").reset_index(drop=True)
        else:
            merged = fresh.drop_duplicates(subset=["date"], keep="last")
            merged = merged.sort_values("date").reset_index(drop=True)

        tmp = path.with_suffix(".parquet.tmp")
        merged.to_parquet(tmp, index=False)
        os.replace(tmp, path)

        self._upsert_progress(code, pd.Timestamp(merged["date"].max()), len(merged))
        self.updated += 1
        self.new_rows += len(fresh)

    def _upsert_progress(self, code: str, last_date: pd.Timestamp, rows: int) -> None:
        mask = self.progress["code"].astype(str).str.zfill(6) == code
        if mask.any():
            self.progress.loc[mask, "last_date"] = last_date
            self.progress.loc[mask, "rows"] = rows
        else:
            self.progress.loc[len(self.progress)] = [code, last_date, rows]

    def save_progress(self) -> None:
        tmp = PROGRESS_PATH.with_suffix(".parquet.tmp")
        self.progress.to_parquet(tmp, index=False)
        os.replace(tmp, PROGRESS_PATH)

    def run(self, codes: list[str], limit: int | None) -> None:
        if limit is not None:
            codes = codes[:limit]
        self.log(f"update start, total={len(codes)}, end_date={self.end_date}")
        for idx, code in enumerate(codes, 1):
            try:
                self.process(code)
            except Exception as exc:  # noqa: BLE001 - continue with next stock
                self.failures.append(code)
                self.log(f"FAIL {idx}/{len(codes)} {code}: {exc}")
                time.sleep(1.0)
                continue
            if idx % CHECKPOINT_EVERY == 0:
                self.save_progress()
                self.log(
                    f"progress {idx}/{len(codes)} updated={self.updated} "
                    f"new_rows={self.new_rows} skipped={self.skipped} "
                    f"failures={len(self.failures)}"
                )
            if self.sleep_seconds > 0:
                time.sleep(self.sleep_seconds)
        self.save_progress()
        self.log(
            f"done updated={self.updated} new_rows={self.new_rows} "
            f"skipped={self.skipped} failures={len(self.failures)} "
            f"failed_codes={','.join(self.failures[:50])}"
        )


def load_codes() -> list[str]:
    df = pd.read_parquet(LIST_PATH)
    return [str(c).zfill(6) for c in df["code"].tolist()]


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Incremental daily bar updater")
    parser.add_argument("--end-date", default=datetime.now().strftime("%Y-%m-%d"))
    parser.add_argument("--sleep", type=float, default=0.05)
    parser.add_argument("--limit", type=int, default=None)
    parser.add_argument("--codes", default="", help="comma separated codes")
    parser.add_argument(
        "--timeout", type=int, default=SOCKET_TIMEOUT, help="socket timeout (seconds)"
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    configure_network("daily-update")
    # 必须在 baostock login 之前设置，否则连接建立阶段的挂起不受控。
    socket.setdefaulttimeout(args.timeout)
    DAILY_DIR.mkdir(parents=True, exist_ok=True)
    codes = (
        [c.strip().zfill(6) for c in args.codes.split(",") if c.strip()]
        if args.codes
        else load_codes()
    )
    login = bs.login()
    if login.error_code != "0":
        raise RuntimeError(f"baostock login failed: {login.error_msg}")
    try:
        Collector(args.end_date, args.sleep).run(codes, args.limit)
    finally:
        bs.logout()


if __name__ == "__main__":
    main()
