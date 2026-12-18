#!/usr/bin/env python
"""Report renderer for Phase 10b. Invoked by Node JobManager via child_process.spawn.

CLI:
    python scripts/generate_report.py --job-id <int> --params '<json>'

Output protocol:
    - Progress: prints to stdout (Node collects to logTail)
    - Success: LAST line of stdout must be exactly 'ARTIFACT_PATH=<absolute path>'
    - Failure: exit code != 0; Node captures stderr tail into CollectionJob.error
"""
from __future__ import annotations

import argparse
import json
import sys
import traceback
from datetime import datetime, timedelta, timezone
from pathlib import Path

# REPO_ROOT is two parents up from this script (scripts/ -> REPO_ROOT)
REPO_ROOT = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = REPO_ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))
FONT_PATH = SCRIPTS_DIR / "fonts" / "NotoSansSC-Regular.ttf"

# 报告目录 (按月分目录)
def reports_dir() -> Path:
    month = datetime.now(timezone.utc).strftime("%Y-%m")
    d = REPO_ROOT / "data" / "reports" / month
    d.mkdir(parents=True, exist_ok=True)
    return d


def emit_artifact_path(path: Path) -> None:
    """末行打印 ARTIFACT_PATH=... 供 Node 解析."""
    print(f"ARTIFACT_PATH={path.resolve()}", flush=True)


def fail(message: str) -> None:
    """打印错误到 stderr, exit 1."""
    print(message, file=sys.stderr, flush=True)
    sys.exit(1)


def parse_args() -> tuple[int, dict]:
    p = argparse.ArgumentParser()
    p.add_argument("--job-id", type=int, required=True)
    p.add_argument("--params", type=str, required=True)
    args = p.parse_args()
    try:
        params = json.loads(args.params)
    except json.JSONDecodeError as e:
        fail(f"invalid params JSON: {e}")
    return args.job_id, params


def main() -> None:
    job_id, params = parse_args()
    report_type = params.get("type")
    print(f"start type={report_type} job_id={job_id}", flush=True)

    try:
        if report_type == "stock_research":
            render_stock_research(job_id, params)
        elif report_type == "screener_result":
            render_screener_result(job_id, params)
        elif report_type == "watchlist_snapshot":
            render_watchlist_snapshot(job_id, params)
        elif report_type == "market_summary":
            render_market_summary(job_id, params)
        else:
            fail(f"unknown report type: {report_type}")
    except Exception as e:
        traceback.print_exc(file=sys.stderr)
        fail(f"render failed: {e}")


def render_stock_research(job_id: int, params: dict) -> None:
    """单 PDF, 每只股票一个 section: 标题 + K 线图 + 关键指标 + 调整后价格图."""
    import pandas as pd
    import pyarrow.parquet as pq
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import cm
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    from reportlab.pdfgen import canvas

    codes = params.get("codes", [])
    if not (1 <= len(codes) <= 10):
        fail(f"codes must be 1-10, got {len(codes)}")
    if not all(isinstance(c, str) and len(c) == 6 and c.isdigit() for c in codes):
        fail(f"all codes must be 6 digits, got {codes}")

    pdfmetrics.registerFont(TTFont("NotoSansSC", str(FONT_PATH)))
    output = reports_dir() / f"{job_id}.pdf"
    c = canvas.Canvas(str(output), pagesize=A4)

    # 读取 stock_list
    try:
        stock_list = pq.read_table(REPO_ROOT / "data" / "stock_list.parquet").to_pandas()
    except Exception as e:
        fail(f"failed to read stock_list.parquet: {e}")
    stock_by_code = {str(row["code"]).zfill(6): row for _, row in stock_list.iterrows()}

    for idx, code in enumerate(codes):
        print(f"[{idx + 1}/{len(codes)}] rendering {code}", flush=True)
        stock = stock_by_code.get(code)
        if stock is None:
            print(f"  warn: {code} not in stock_list, skip", flush=True)
            continue

        # 读 daily parquet
        try:
            daily = pq.read_table(REPO_ROOT / "data" / "daily" / f"{code}.parquet").to_pandas()
        except Exception:
            print(f"  warn: no daily data for {code}, skip", flush=True)
            continue

        # 读 adjust_factors (optional)
        adjust = None
        adj_path = REPO_ROOT / "data" / "adjust_factors" / f"{code}.parquet"
        if adj_path.exists():
            try:
                adjust = pq.read_table(adj_path).to_pandas()
            except Exception:
                adjust = None

        _draw_stock_page(c, code, stock, daily, adjust)

    c.save()
    emit_artifact_path(output)


def _draw_stock_page(c, code, stock, daily, adjust) -> None:
    """单只股票一页 PDF."""
    import io
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from reportlab.lib.units import cm
    from reportlab.pdfgen import canvas
    import pandas as pd

    width, height = c._pagesize

    # 标题
    name = stock.get("displayName") or stock.get("name") or stock.get("full_name") or ""
    industry = stock.get("industry") or "—"
    market = stock.get("market") or "—"
    list_date = stock.get("listDate") or stock.get("list_date") or "—"

    c.setFont("NotoSansSC", 16)
    c.drawString(2 * cm, height - 2 * cm, f"{code} {name}")
    c.setFont("NotoSansSC", 10)
    c.drawString(2 * cm, height - 2.7 * cm, f"行业: {industry}    市场: {market}    上市: {list_date}")

    # K 线图 (近 250 日)
    recent = daily.tail(250).copy()
    if recent.empty:
        c.showPage()
        return

    # 计算 MA
    for n in [5, 10, 20]:
        recent[f"MA{n}"] = recent["close"].rolling(n).mean()

    fig, ax = plt.subplots(figsize=(8, 4))
    ax.plot(recent.index, recent["close"], label="Close", color="black", linewidth=1)
    for n, color in [(5, "red"), (10, "orange"), (20, "blue")]:
        ax.plot(recent.index, recent[f"MA{n}"], label=f"MA{n}", color=color, linewidth=0.8)
    ax.set_title(f"{code} 日线 (近 250 日)")
    ax.legend(loc="best", fontsize=8)
    ax.grid(True, alpha=0.3)

    buf = io.BytesIO()
    fig.tight_layout()
    fig.savefig(buf, format="png", dpi=100)
    plt.close(fig)
    buf.seek(0)
    from reportlab.lib.utils import ImageReader
    img = ImageReader(buf)
    c.drawImage(img, 2 * cm, height - 13 * cm, width=16 * cm, height=8 * cm, preserveAspectRatio=True)

    # 关键指标表
    latest = recent.iloc[-1]
    high_52w = recent["high"].max()
    low_52w = recent["low"].min()
    c.setFont("NotoSansSC", 10)
    y = height - 15 * cm
    rows = [
        ("最新价", f"{latest['close']:.2f}"),
        ("当日成交额", f"{latest.get('amount', 0):,.0f}" if 'amount' in latest.index else "—"),
        ("当日涨跌幅", f"{(latest['close'] / recent.iloc[-2]['close'] - 1) * 100:.2f}%" if len(recent) >= 2 else "—"),
        ("52 周高", f"{high_52w:.2f}"),
        ("52 周低", f"{low_52w:.2f}"),
    ]
    for label, val in rows:
        c.drawString(2 * cm, y, f"{label}: {val}")
        y -= 0.6 * cm

    # 调整后价格对比 (近 30 日, 若 adjust 存在)
    if adjust is not None and not adjust.empty:
        last30 = recent.tail(30).copy()
        last30_reset = last30.reset_index()
        fig2, ax2 = plt.subplots(figsize=(8, 3))
        ax2.plot(range(len(last30_reset)), last30_reset["close"], label="不复权", color="gray")
        # 应用 adjust 因子 (前复权 close = close * factor / 最新 factor)
        factor_col = "factor" if "factor" in adjust.columns else ("adjFactor" if "adjFactor" in adjust.columns else None)
        if factor_col is not None and "date" in adjust.columns:
            date_src = last30_reset["date"] if "date" in last30_reset.columns else last30_reset["index"]
            last30_reset["date_iso"] = pd.to_datetime(date_src).dt.strftime("%Y-%m-%d")
            adj_sorted = adjust.copy()
            adj_sorted["date_iso"] = pd.to_datetime(adj_sorted["date"]).dt.strftime("%Y-%m-%d")
            adj_sorted = adj_sorted.sort_values("date_iso")
            adj_map = dict(zip(adj_sorted["date_iso"], adj_sorted[factor_col].astype(float)))
            latest_adj = float(adj_sorted[factor_col].iloc[-1])
            if latest_adj > 0:
                last30_reset["adjClose"] = last30_reset.apply(
                    lambda r: r["close"] * adj_map.get(str(r["date_iso"]), latest_adj) / latest_adj,
                    axis=1,
                )
                ax2.plot(range(len(last30_reset)), last30_reset["adjClose"], label="前复权", color="red")
        ax2.set_title(f"{code} 前复权 vs 不复权 (近 30 日)")
        ax2.legend(loc="best", fontsize=8)
        ax2.grid(True, alpha=0.3)
        buf2 = io.BytesIO()
        fig2.tight_layout()
        fig2.savefig(buf2, format="png", dpi=100)
        plt.close(fig2)
        buf2.seek(0)
        img2 = ImageReader(buf2)
        c.drawImage(img2, 2 * cm, 2 * cm, width=16 * cm, height=5 * cm, preserveAspectRatio=True)

    c.showPage()


def render_screener_result(job_id: int, params: dict) -> None:
    """调用 /api/screener/run 同款算法, 输出 csv + xlsx 到 data/reports/<YYYY-MM>/<jobId>.{csv,xlsx}.

    v1 简化: 在 Python 端 inline 实现基础筛选 (PE / PB / 总市值), 不调用 Node 端.
    更复杂筛选规则后续接入.
    """
    import io
    import pandas as pd
    import pyarrow.parquet as pq
    from openpyxl import Workbook
    from openpyxl.styles import Font

    query = params.get("query", {})
    print(f"screener query: {json.dumps(query, ensure_ascii=False)}", flush=True)

    # 支持 industry / codePrefix / peMin / peMax / pbMin / pbMax / turnMin 过滤
    daily_dir = REPO_ROOT / "data" / "daily"
    stock_list = pq.read_table(REPO_ROOT / "data" / "stock_list.parquet").to_pandas()
    stock_list["_code"] = stock_list["code"].astype(str).str.zfill(6)
    meta_map = stock_list.set_index("_code").to_dict("index")

    # 应用 industry / codePrefix 过滤
    filtered_df = stock_list
    if query.get("industry"):
        filtered_df = filtered_df[filtered_df["industry"] == query["industry"]]
    if query.get("codePrefix"):
        prefix = str(query["codePrefix"]).strip()
        filtered_df = filtered_df[filtered_df["_code"].str.startswith(prefix)]
    codes = set(filtered_df["_code"])

    pe_min = query.get("peMin")
    pe_max = query.get("peMax")
    pb_min = query.get("pbMin")
    pb_max = query.get("pbMax")
    turn_min = query.get("turnMin")

    print(f"filtered to {len(codes)} stocks", flush=True)

    rows = []
    for code in sorted(codes):
        path = daily_dir / f"{code}.parquet"
        if not path.exists():
            continue
        try:
            df = pq.read_table(path).to_pandas()
        except Exception:
            continue
        if df.empty:
            continue
        latest = df.iloc[-1]
        pe = float(latest["peTTM"]) if "peTTM" in df.columns and pd.notna(latest["peTTM"]) else None
        pb = float(latest["pbMRQ"]) if "pbMRQ" in df.columns and pd.notna(latest["pbMRQ"]) else None
        turn = float(latest["turn"]) if "turn" in df.columns and pd.notna(latest["turn"]) else None
        if pe_min is not None and (pe is None or pe < float(pe_min)):
            continue
        if pe_max is not None and (pe is None or pe > float(pe_max)):
            continue
        if pb_min is not None and (pb is None or pb < float(pb_min)):
            continue
        if pb_max is not None and (pb is None or pb > float(pb_max)):
            continue
        if turn_min is not None and (turn is None or turn < float(turn_min)):
            continue
        meta = meta_map.get(code, {})
        name = meta.get("name") or meta.get("full_name") or ""
        industry = meta.get("industry") or ""
        rows.append({
            "code": code,
            "name": name,
            "industry": industry,
            "date": str(latest.get("date", "")),
            "close": float(latest["close"]),
            "open": float(latest["open"]),
            "high": float(latest["high"]),
            "low": float(latest["low"]),
            "volume": float(latest.get("volume", 0)),
            "amount": float(latest.get("amount", 0)),
        })

    df_out = pd.DataFrame(rows)

    # CSV (UTF-8 BOM)
    csv_path = reports_dir() / f"{job_id}.csv"
    df_out.to_csv(csv_path, index=False, encoding="utf-8-sig")

    # XLSX
    xlsx_path = reports_dir() / f"{job_id}.xlsx"
    wb = Workbook()
    ws = wb.active
    ws.title = "screener"
    if not df_out.empty:
        ws.append(list(df_out.columns))
        for cell in ws[1]:
            cell.font = Font(bold=True)
        for _, r in df_out.iterrows():
            ws.append([r[c] for c in df_out.columns])
        # 列宽自适应
        for col_idx, col_name in enumerate(df_out.columns, 1):
            max_len = max(
                [len(str(col_name))] + [len(str(v)) for v in df_out[col_name].head(100)]
            )
            ws.column_dimensions[ws.cell(row=1, column=col_idx).column_letter].width = min(max_len + 2, 30)
    wb.save(xlsx_path)

    emit_artifact_path(csv_path)
    print(f"ARTIFACT_XLSX_PATH={xlsx_path.resolve()}", flush=True)


def render_watchlist_snapshot(job_id: int, params: dict) -> None:
    """CSV: UserWatchlist join User + stock_list."""
    import pandas as pd
    import pyarrow.parquet as pq
    from factor_pipeline.db import get_conn

    owner = params.get("ownerUserId")
    print(f"watchlist_snapshot owner={owner or '<all>'}", flush=True)

    with get_conn() as conn:
        sql = """
            SELECT uw.userId, u.username, uw.code, uw.createdAt
            FROM UserWatchlist uw
            JOIN User u ON u.id = uw.userId
            {where}
            ORDER BY uw.userId ASC, uw.code ASC
        """.format(where=("WHERE uw.userId = %s" if owner else ""))
        with conn.cursor() as cur:
            if owner:
                cur.execute(sql, (int(owner),))
            else:
                cur.execute(sql)
            rows = cur.fetchall()

    stock_list = pq.read_table(REPO_ROOT / "data" / "stock_list.parquet").to_pandas()
    name_by_code = {
        str(r["code"]).zfill(6): r.get("name") or r.get("displayName") or r.get("full_name") or ""
        for _, r in stock_list.iterrows()
    }

    out_path = reports_dir() / f"{job_id}.csv"
    with open(out_path, "w", encoding="utf-8-sig", newline="") as f:
        import csv
        w = csv.writer(f)
        w.writerow(["userId", "username", "stockCode", "stockName", "addedAt"])
        for row in rows:
            if isinstance(row, dict):
                user_id = row["userId"]
                username = row["username"]
                code = row["code"]
                created_at = row["createdAt"]
            else:
                user_id, username, code, created_at = row
            code_z = str(code).zfill(6)
            w.writerow([user_id, username, code_z, name_by_code.get(code_z, ""), str(created_at)])

    emit_artifact_path(out_path)


def render_market_summary(job_id: int, params: dict) -> None:
    """单 PDF: 全市场 daily 聚合, 涨跌幅 / 成交额榜 + 行业聚合."""
    import io
    from datetime import datetime, timedelta, timezone

    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import pandas as pd
    import pyarrow.parquet as pq
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import cm
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    from reportlab.pdfgen import canvas
    from reportlab.lib.utils import ImageReader

    # 决定日期
    shanghai = timezone(timedelta(hours=8))
    today_sh = datetime.now(shanghai).date()
    yesterday = today_sh - timedelta(days=1)
    while yesterday.weekday() >= 5:  # 周六(5)/周日(6) → 向前
        yesterday -= timedelta(days=1)
    target_date = params.get("date") or yesterday.strftime("%Y-%m-%d")
    print(f"market_summary target_date={target_date}", flush=True)

    pdfmetrics.registerFont(TTFont("NotoSansSC", str(FONT_PATH)))
    output = reports_dir() / f"{job_id}.pdf"

    # 聚合全市场
    daily_dir = REPO_ROOT / "data" / "daily"
    stock_list = pq.read_table(REPO_ROOT / "data" / "stock_list.parquet").to_pandas()
    name_by_code = {
        str(r["code"]).zfill(6): r.get("name") or r.get("displayName") or r.get("full_name") or ""
        for _, r in stock_list.iterrows()
    }
    industry_by_code = {
        str(r["code"]).zfill(6): r.get("industry", "")
        for _, r in stock_list.iterrows()
    }

    found = 0
    rows = []
    for code in name_by_code:
        path = daily_dir / f"{code}.parquet"
        if not path.exists():
            continue
        try:
            df = pq.read_table(path).to_pandas()
        except Exception:
            continue
        if df.empty:
            continue
        # 找到 target_date 行
        df["date_str"] = df["date"].astype(str)
        target = df[df["date_str"] == target_date.replace("-", "")]
        if target.empty:
            target = df[df["date_str"] == target_date]
        if target.empty:
            continue
        row = target.iloc[-1]
        prev_close = None
        prev_idx = df.index.get_loc(target.index[-1])
        if prev_idx > 0:
            prev_close = float(df.iloc[prev_idx - 1]["close"])
        pct = ((float(row["close"]) / prev_close) - 1) * 100 if prev_close else 0.0
        rows.append({
            "code": code,
            "name": name_by_code.get(code, ""),
            "industry": industry_by_code.get(code, ""),
            "close": float(row["close"]),
            "pctChange": pct,
            "amount": float(row.get("amount", 0)),
            "volume": float(row.get("volume", 0)),
        })
        found += 1

    if found == 0:
        fail(f"no trading data on {target_date}")

    df = pd.DataFrame(rows)
    print(f"aggregated {len(df)} stocks for {target_date}", flush=True)

    # 总成交额 (亿元)
    total_amount_yi = df["amount"].sum() / 1e8
    up = (df["pctChange"] > 0).sum()
    down = (df["pctChange"] < 0).sum()
    flat = (df["pctChange"] == 0).sum()

    gainers = df.nlargest(10, "pctChange")
    losers = df.nsmallest(10, "pctChange")
    top_amount = df.nlargest(10, "amount")
    industry_pct = df.groupby("industry")["pctChange"].mean().sort_values()
    industry_top = industry_pct.nlargest(5)
    industry_bot = industry_pct.nsmallest(5)

    # PDF
    c = canvas.Canvas(str(output), pagesize=A4)
    width, height = c._pagesize

    c.setFont("NotoSansSC", 18)
    c.drawString(2 * cm, height - 2 * cm, f"A 股市场摘要 · {target_date}")
    c.setFont("NotoSansSC", 12)
    c.drawString(2 * cm, height - 3 * cm, f"覆盖 {len(df)} 只股票, 总成交额 {total_amount_yi:.2f} 亿元")
    c.drawString(2 * cm, height - 3.7 * cm, f"上涨 {up} / 下跌 {down} / 平盘 {flat}")

    # 涨幅榜
    y = height - 5 * cm
    c.setFont("NotoSansSC", 14)
    c.drawString(2 * cm, y, "涨幅榜 Top 10")
    y -= 0.7 * cm
    c.setFont("NotoSansSC", 10)
    for _, r in gainers.iterrows():
        c.drawString(2 * cm, y, f"{r['code']} {str(r['name'])[:8]:<10} {r['pctChange']:+.2f}%")
        y -= 0.5 * cm
        if y < 5 * cm:
            break

    # 跌幅榜 (新页)
    c.showPage()
    c.setFont("NotoSansSC", 14)
    c.drawString(2 * cm, height - 2 * cm, "跌幅榜 Top 10")
    y = height - 3 * cm
    c.setFont("NotoSansSC", 10)
    for _, r in losers.iterrows():
        c.drawString(2 * cm, y, f"{r['code']} {str(r['name'])[:8]:<10} {r['pctChange']:+.2f}%")
        y -= 0.5 * cm

    # 成交额 Top 10
    y -= 1 * cm
    c.setFont("NotoSansSC", 14)
    c.drawString(2 * cm, y, "成交额 Top 10 (亿元)")
    y -= 0.7 * cm
    c.setFont("NotoSansSC", 10)
    for _, r in top_amount.iterrows():
        c.drawString(2 * cm, y, f"{r['code']} {str(r['name'])[:8]:<10} {r['amount']/1e8:.2f}")
        y -= 0.5 * cm

    # 行业聚合 (新页)
    c.showPage()
    c.setFont("NotoSansSC", 14)
    c.drawString(2 * cm, height - 2 * cm, "行业涨跌幅均值 Top 5")
    y = height - 3 * cm
    c.setFont("NotoSansSC", 10)
    for ind, pct in industry_top.items():
        c.drawString(2 * cm, y, f"{str(ind)[:20]:<22} {pct:+.2f}%")
        y -= 0.5 * cm

    y -= 1 * cm
    c.setFont("NotoSansSC", 14)
    c.drawString(2 * cm, y, "行业涨跌幅均值 Bottom 5")
    y -= 0.7 * cm
    c.setFont("NotoSansSC", 10)
    for ind, pct in industry_bot.items():
        c.drawString(2 * cm, y, f"{str(ind)[:20]:<22} {pct:+.2f}%")
        y -= 0.5 * cm

    c.save()
    emit_artifact_path(output)


if __name__ == "__main__":
    main()