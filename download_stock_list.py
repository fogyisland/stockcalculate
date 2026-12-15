"""下载并保存沪深北 A 股股票列表。"""

from pathlib import Path
import time
import pandas as pd
import akshare as ak

from net_proxy import configure_network


DATA_DIR = Path("data")
CSV_PATH = DATA_DIR / "stock_list.csv"
PARQUET_PATH = DATA_DIR / "stock_list.parquet"

SH_COLUMNS = {
    "证券代码": "code",
    "证券简称": "name",
    "公司全称": "full_name",
    "上市日期": "list_date",
}

SZ_COLUMNS = {
    "A股代码": "code",
    "A股简称": "name",
    "所属行业": "industry",
    "A股上市日期": "list_date",
}

BJ_COLUMNS = {
    "证券代码": "code",
    "证券简称": "name",
    "所属行业": "industry",
    "上市日期": "list_date",
}

SH_FIELDS = ["code", "name", "full_name", "list_date"]
SZ_FIELDS = ["code", "name", "industry", "list_date"]
BJ_FIELDS = ["code", "name", "industry", "list_date"]

OUTPUT_COLUMNS = ["code", "name", "market", "full_name", "industry", "list_date", "status"]


def _with_retry(fn, attempts: int = 3, sleep: float = 2.0):
    last_err = None
    for i in range(attempts):
        try:
            return fn()
        except Exception as e:  # noqa: BLE001
            last_err = e
            time.sleep(sleep)
    raise last_err


def fetch_sh() -> pd.DataFrame:
    df = _with_retry(ak.stock_info_sh_name_code)
    df = df.rename(columns=SH_COLUMNS)
    df = df.reindex(columns=SH_FIELDS)
    df["market"] = "上交所"
    return df


def fetch_sz() -> pd.DataFrame:
    df = _with_retry(ak.stock_info_sz_name_code)
    df = df.rename(columns=SZ_COLUMNS)
    df = df.reindex(columns=SZ_FIELDS)
    df["market"] = "深交所"
    return df


def fetch_bj() -> pd.DataFrame:
    df = _with_retry(ak.stock_info_bj_name_code)
    df = df.rename(columns=BJ_COLUMNS)
    df = df.reindex(columns=BJ_FIELDS)
    df["market"] = "北交所"
    return df


def normalize(df: pd.DataFrame) -> pd.DataFrame:
    df = df.copy()
    df["list_date"] = pd.to_datetime(df["list_date"], errors="coerce")
    df["status"] = "在市"
    df["full_name"] = df.get("full_name")
    df["industry"] = df.get("industry")
    return df.reindex(columns=OUTPUT_COLUMNS)


def save(df: pd.DataFrame) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    df.to_csv(CSV_PATH, index=False, encoding="utf-8-sig")
    df.to_parquet(PARQUET_PATH, index=False)


def main() -> None:
    configure_network("stock-list")
    parts = [fetch_sh(), fetch_sz(), fetch_bj()]
    df = pd.concat(parts, ignore_index=True)
    df = normalize(df)
    save(df)
    print(f"total: {len(df)}")
    print(df.head())


if __name__ == "__main__":
    main()
