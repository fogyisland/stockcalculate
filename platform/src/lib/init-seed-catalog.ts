/**
 * Static seed definitions that mirror the project's existing Python/Prisma
 * seed sources. Kept in TypeScript so the admin initialization page can run
 * without shelling out to Python (and without relying on Python's DB config).
 *
 * Source of truth reference:
 *   - platform/prisma/seed.ts                  (RBAC + default users)
 *   - scripts/factor_pipeline/seed_factor_catalog.py  (39 factors)
 */

export interface PermissionDef {
  code: string;
  name: string;
}

export interface RoleDef {
  code: string;
  name: string;
  permissions: string[];
}

export interface DefaultUserDef {
  username: string;
  password: string;
  displayName: string;
  roleCode: string;
}

export interface FactorDef {
  factorName: string;
  dimension: string;
  formula: string;
  source: string;
}

export const PERMISSIONS: PermissionDef[] = [
  { code: "data:read", name: "查看数据" },
  { code: "screener:run", name: "运行选股" },
  { code: "backtest:run", name: "运行回测" },
  { code: "factor:run", name: "运行因子分析" },
  { code: "realtime:read", name: "查看实时行情" },
  { code: "report:export", name: "浏览与下载报告" },
  { code: "report:config", name: "配置报告调度" },
  { code: "job:run", name: "触发采集任务" },
  { code: "admin:user", name: "管理用户" },
  { code: "admin:role", name: "管理角色" },
];

const ALL_PERMISSION_CODES = PERMISSIONS.map((permission) => permission.code);

export const ROLES: RoleDef[] = [
  { code: "admin", name: "管理员", permissions: ALL_PERMISSION_CODES },
  {
    code: "researcher",
    name: "研究员",
    permissions: ["data:read", "screener:run", "backtest:run", "factor:run", "report:export"],
  },
  {
    code: "viewer",
    name: "访客",
    permissions: ["data:read", "realtime:read", "report:export"],
  },
];

export const DEFAULT_USERS: DefaultUserDef[] = [
  { username: "admin", password: "admin", displayName: "系统管理员", roleCode: "admin" },
  { username: "viewer", password: "viewer", displayName: "访客", roleCode: "viewer" },
];

export const FACTOR_DEFINITIONS: FactorDef[] = [
  // 情绪 (6)
  { factorName: "post_vol_5d", dimension: "sentiment", formula: "Σ post_count over 5d", source: "guba" },
  {
    factorName: "post_vol_chg_5d",
    dimension: "sentiment",
    formula: "(5d_mean - 20d_mean) / 20d_std",
    source: "guba",
  },
  {
    factorName: "reply_ratio_5d",
    dimension: "sentiment",
    formula: "reply_count / post_count over 5d",
    source: "guba",
  },
  { factorName: "read_vol_5d", dimension: "sentiment", formula: "Σ read_count over 5d", source: "guba" },
  {
    factorName: "sentiment_score_5d",
    dimension: "sentiment",
    formula: "mean(NLP_score) over 5d",
    source: "guba:nlp",
  },
  {
    factorName: "sentiment_extreme",
    dimension: "sentiment",
    formula: "abs(zscore) > 2σ → 1",
    source: "guba:nlp",
  },
  // 量价 (8)
  { factorName: "amplitude", dimension: "technical", formula: "(high - low) / close", source: "daily_kline" },
  {
    factorName: "volume_ratio",
    dimension: "technical",
    formula: "volume / mean(volume_20d)",
    source: "daily_kline",
  },
  {
    factorName: "turnover_pct",
    dimension: "technical",
    formula: "volume / float_shares",
    source: "daily_kline",
  },
  { factorName: "rsi_6", dimension: "technical", formula: "RSI(6)", source: "daily_kline" },
  { factorName: "kdj_k", dimension: "technical", formula: "KDJ K", source: "daily_kline" },
  { factorName: "kdj_j", dimension: "technical", formula: "KDJ J", source: "daily_kline" },
  {
    factorName: "upper_shadow_ratio",
    dimension: "technical",
    formula: "(high - max(open,close)) / amplitude",
    source: "daily_kline",
  },
  {
    factorName: "close_momentum_20d",
    dimension: "technical",
    formula: "close / close.shift(20) - 1",
    source: "daily_kline",
  },
  // 资金流 (6)
  {
    factorName: "main_capital_flow_5d",
    dimension: "capital",
    formula: "Σ 主力净流入 over 5d",
    source: "akshare:fund_flow",
  },
  {
    factorName: "retail_capital_flow_5d",
    dimension: "capital",
    formula: "Σ 小单净流入 over 5d",
    source: "akshare:fund_flow",
  },
  {
    factorName: "main_to_retail_ratio",
    dimension: "capital",
    formula: "main / (main + retail)",
    source: "akshare:fund_flow",
  },
  {
    factorName: "lhb_present_5d",
    dimension: "capital",
    formula: "5d 内是否上龙虎榜",
    source: "akshare:lhb",
  },
  {
    factorName: "lhb_net_buy_5d",
    dimension: "capital",
    formula: "近 5 日龙虎榜净买入",
    source: "akshare:lhb",
  },
  {
    factorName: "margin_balance_chg_5d",
    dimension: "capital",
    formula: "(融资余额_T - 余额_T-5) / 余额_T-5",
    source: "akshare:margin",
  },
  // 外部 (4)
  {
    factorName: "sector_momentum_5d",
    dimension: "external",
    formula: "行业板块 5d 涨跌幅",
    source: "akshare:sector",
  },
  {
    factorName: "sector_volume_amp",
    dimension: "external",
    formula: "板块当日成交额 / 20d 均",
    source: "akshare:sector",
  },
  {
    factorName: "us_futures_overnight",
    dimension: "external",
    formula: "美股期货隔夜涨跌幅",
    source: "akshare:futures",
  },
  {
    factorName: "industry_beta_20d",
    dimension: "external",
    formula: "个股 vs 行业指数 20d beta",
    source: "akshare:sector",
  },
  // A 股生态 - 监管 (2)
  {
    factorName: "has_regulatory_letter_5d",
    dimension: "a_share_specific",
    formula: "5d 内是否收监管函",
    source: "akshare:circular",
  },
  {
    factorName: "in_monitor_list_recent",
    dimension: "a_share_specific",
    formula: "是否在最近一期监控名单",
    source: "scrape:szse_sse",
  },
  // A 股生态 - 龙虎席位 (3)
  {
    factorName: "seat_mainforce_ratio",
    dimension: "a_share_specific",
    formula: "游资席位净买入 / 总净买入",
    source: "akshare:lhb+seat_mapping",
  },
  {
    factorName: "seat_retail_lhasa_ratio",
    dimension: "a_share_specific",
    formula: "拉萨天团席位占比",
    source: "akshare:lhb+seat_mapping",
  },
  {
    factorName: "seat_top1_concentration",
    dimension: "a_share_specific",
    formula: "买一金额 / 买一到买五总和",
    source: "akshare:lhb",
  },
  // A 股生态 - 公告 (4)
  {
    factorName: "has_reduction_5d",
    dimension: "a_share_specific",
    formula: "5d 内是否有减持公告",
    source: "akshare:announcement",
  },
  {
    factorName: "has_earnings_surprise_pos_5d",
    dimension: "a_share_specific",
    formula: "业绩预增/扭亏",
    source: "akshare:announcement",
  },
  {
    factorName: "has_acquisition_5d",
    dimension: "a_share_specific",
    formula: "重组/并购公告",
    source: "akshare:announcement",
  },
  {
    factorName: "has_investigation_5d",
    dimension: "a_share_specific",
    formula: "证监会立案",
    source: "akshare:announcement",
  },
  // A 股生态 - 市场情绪 (4)
  {
    factorName: "mkt_limit_up_count",
    dimension: "a_share_specific",
    formula: "当日涨停家数",
    source: "akshare:zt_pool",
  },
  {
    factorName: "mkt_blast_rate",
    dimension: "a_share_specific",
    formula: "当日炸板率",
    source: "akshare:zt_pool",
  },
  {
    factorName: "mkt_yesterday_lu_avg_ret",
    dimension: "a_share_specific",
    formula: "昨日涨停股今日均收益",
    source: "akshare:zt_pool",
  },
  {
    factorName: "mkt_consecutive_max",
    dimension: "a_share_specific",
    formula: "当日最高连板数",
    source: "akshare:zt_pool",
  },
  // A 股生态 - 融券+筹码 (2)
  {
    factorName: "margin_short_chg_5d",
    dimension: "a_share_specific",
    formula: "(融券余额_T - T-5) / T-5",
    source: "akshare:margin",
  },
  {
    factorName: "price_to_recent_high_pct",
    dimension: "a_share_specific",
    formula: "(close - high_60d) / high_60d",
    source: "daily_kline",
  },
];
