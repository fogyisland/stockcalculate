"""Seed factor_catalog with the 39 factor definitions for Phase 11.

Column names: Prisma default camelCase (factorName / dimension / formula /
source / enabled / createdAt). `INSERT ... ON DUPLICATE KEY UPDATE` makes
re-runs idempotent and matches the brief's intent (SQLite `INSERT OR REPLACE`
syntax does not exist on MySQL; `ON DUPLICATE KEY UPDATE` is the equivalent).
"""
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))

from factor_pipeline.db import executemany

FACTORS = [
    # 情绪 (6)
    ("post_vol_5d", "sentiment", "Σ post_count over 5d", "guba"),
    ("post_vol_chg_5d", "sentiment", "(5d_mean - 20d_mean) / 20d_std", "guba"),
    ("reply_ratio_5d", "sentiment", "reply_count / post_count over 5d", "guba"),
    ("read_vol_5d", "sentiment", "Σ read_count over 5d", "guba"),
    ("sentiment_score_5d", "sentiment", "mean(NLP_score) over 5d", "guba:nlp"),
    ("sentiment_extreme", "sentiment", "abs(zscore) > 2σ → 1", "guba:nlp"),
    # 量价 (8)
    ("amplitude", "technical", "(high - low) / close", "daily_kline"),
    ("volume_ratio", "technical", "volume / mean(volume_20d)", "daily_kline"),
    ("turnover_pct", "technical", "volume / float_shares", "daily_kline"),
    ("rsi_6", "technical", "RSI(6)", "daily_kline"),
    ("kdj_k", "technical", "KDJ K", "daily_kline"),
    ("kdj_j", "technical", "KDJ J", "daily_kline"),
    ("upper_shadow_ratio", "technical", "(high - max(open,close)) / amplitude", "daily_kline"),
    ("close_momentum_20d", "technical", "close / close.shift(20) - 1", "daily_kline"),
    # 资金流 (6)
    ("main_capital_flow_5d", "capital", "Σ 主力净流入 over 5d", "akshare:fund_flow"),
    ("retail_capital_flow_5d", "capital", "Σ 小单净流入 over 5d", "akshare:fund_flow"),
    ("main_to_retail_ratio", "capital", "main / (main + retail)", "akshare:fund_flow"),
    ("lhb_present_5d", "capital", "5d 内是否上龙虎榜", "akshare:lhb"),
    ("lhb_net_buy_5d", "capital", "近 5 日龙虎榜净买入", "akshare:lhb"),
    ("margin_balance_chg_5d", "capital", "(融资余额_T - 余额_T-5) / 余额_T-5", "akshare:margin"),
    # 外部 (4)
    ("sector_momentum_5d", "external", "行业板块 5d 涨跌幅", "akshare:sector"),
    ("sector_volume_amp", "external", "板块当日成交额 / 20d 均", "akshare:sector"),
    ("us_futures_overnight", "external", "美股期货隔夜涨跌幅", "akshare:futures"),
    ("industry_beta_20d", "external", "个股 vs 行业指数 20d beta", "akshare:sector"),
    # A 股生态 - 监管 (2)
    ("has_regulatory_letter_5d", "a_share_specific", "5d 内是否收监管函", "akshare:circular"),
    ("in_monitor_list_recent", "a_share_specific", "是否在最近一期监控名单", "scrape:szse_sse"),
    # A 股生态 - 龙虎席位 (3)
    ("seat_mainforce_ratio", "a_share_specific", "游资席位净买入 / 总净买入", "akshare:lhb+seat_mapping"),
    ("seat_retail_lhasa_ratio", "a_share_specific", "拉萨天团席位占比", "akshare:lhb+seat_mapping"),
    ("seat_top1_concentration", "a_share_specific", "买一金额 / 买一到买五总和", "akshare:lhb"),
    # A 股生态 - 公告 (4)
    ("has_reduction_5d", "a_share_specific", "5d 内是否有减持公告", "akshare:announcement"),
    ("has_earnings_surprise_pos_5d", "a_share_specific", "业绩预增/扭亏", "akshare:announcement"),
    ("has_acquisition_5d", "a_share_specific", "重组/并购公告", "akshare:announcement"),
    ("has_investigation_5d", "a_share_specific", "证监会立案", "akshare:announcement"),
    # A 股生态 - 市场情绪 (4)
    ("mkt_limit_up_count", "a_share_specific", "当日涨停家数", "akshare:zt_pool"),
    ("mkt_blast_rate", "a_share_specific", "当日炸板率", "akshare:zt_pool"),
    ("mkt_yesterday_lu_avg_ret", "a_share_specific", "昨日涨停股今日均收益", "akshare:zt_pool"),
    ("mkt_consecutive_max", "a_share_specific", "当日最高连板数", "akshare:zt_pool"),
    # A 股生态 - 融券+筹码 (2)
    ("margin_short_chg_5d", "a_share_specific", "(融券余额_T - T-5) / T-5", "akshare:margin"),
    ("price_to_recent_high_pct", "a_share_specific", "(close - high_60d) / high_60d", "daily_kline"),
]


def run():
    # MySQL datetime(3) column has no timezone; strip tz to match.
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    rows = [(name, dim, formula, src, 1, now) for name, dim, formula, src in FACTORS]
    executemany(
        """INSERT INTO factorcatalog
              (factorName, dimension, formula, source, enabled, createdAt)
           VALUES (%s, %s, %s, %s, %s, %s)
           ON DUPLICATE KEY UPDATE
              dimension = VALUES(dimension),
              formula   = VALUES(formula),
              source    = VALUES(source),
              enabled   = VALUES(enabled)""",
        rows,
    )
    print(f"Seeded {len(rows)} factors to factorcatalog")


if __name__ == "__main__":
    run()
