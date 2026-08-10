"""检查并重新下载日线为空的股票。"""

from pathlib import Path
import time
import pandas as pd
import baostock as bs


ROOT = Path("data")
LIST_PATH = ROOT / "stock_list.parquet"
DAILY_DIR = ROOT / "daily"
PROGRESS_PATH = DAILY_DIR / "_progress.parquet"

FIELDS = "date,code,open,high,low,close,volume,amount,adjustflag,turn,peTTM,pbMRQ,psTTM,pcfNcfTTM,isST"
START_DATE = "2000-01-01"


def code_to_bs(code: str) -> str:
    code = str(code).zfill(6)
    if code.startswith(("60", "68", "90", "11", "13")):
        return f"sh.{code}"
    if code.startswith(("00", "30", "20")):
        return f"sz.{code}"
    if code.startswith(("43", "83", "87", "88")):
        return f"bj.{code}"
    return f"sz.{code}"


def fetch_one(code: str) -> pd.DataFrame:
    bs_code = code_to_bs(code)
    rs = bs.query_history_k_data_plus(
        bs_code, FIELDS,
        start_date=START_DATE, end_date="2030-12-31",
        frequency="d", adjustflag="3",
    )
    rows = []
    while rs.error_code == "0" and rs.next():
        rows.append(rs.get_row_data())
    return pd.DataFrame(rows, columns=rs.fields)


def main() -> None:
    progress = pd.read_parquet(PROGRESS_PATH)
    list_df = pd.read_parquet(LIST_PATH)
    list_df["code"] = list_df["code"].astype(str).str.zfill(6)

    empty_codes = set(progress.loc[progress["rows"] == 0, "code"].astype(str).str.zfill(6))
    file_codes = {p.stem for p in DAILY_DIR.glob("*.parquet")}

    candidates = sorted(empty_codes - file_codes)
    print(f"empty codes (not in files): {len(candidates)}")

    bs.login()
    try:
        recovered = 0
        still_empty = 0
        for i, code in enumerate(candidates, 1):
            try:
                df = fetch_one(code)
            except Exception as e:  # noqa: BLE001
                print(f"{i}/{len(candidates)} {code} FAIL: {e}")
                time.sleep(2)
                still_empty += 1
                continue

            if df.empty:
                still_empty += 1
                continue

            df["date"] = pd.to_datetime(df["date"])
            for c in ["open", "high", "low", "close", "volume", "amount", "turn", "peTTM", "pbMRQ", "psTTM", "pcfNcfTTM"]:
                if c in df.columns:
                    df[c] = pd.to_numeric(df[c], errors="coerce")
            df.to_parquet(DAILY_DIR / f"{code}.parquet", index=False)

            idx = progress.index[progress["code"].astype(str).str.zfill(6) == code]
            progress.loc[idx, "last_date"] = df["date"].max()
            progress.loc[idx, "rows"] = len(df)
            recovered += 1
            if i % 20 == 0:
                progress.to_parquet(PROGRESS_PATH, index=False)
                print(f"{i}/{len(candidates)} {code} rows={len(df)} (recovered={recovered} still_empty={still_empty})")
            time.sleep(0.2)

        progress.to_parquet(PROGRESS_PATH, index=False)
        print(f"\nfinal: recovered={recovered}, still_empty={still_empty}")
    finally:
        bs.logout()


if __name__ == "__main__":
    main()
