# Phase 11 — 多因子短期量化预测 设计规范

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用 4 维度因子（情绪 / 量价 / 资金流 / 外部）+ A 股生态因子（监管 / 龙虎席位 / 公告 / 市场情绪 / 融券）共 39 个特征，预测全市场 Top-1000 股票下一交易日的连续涨幅区间（strong/mid/weak 三分类），并以超短线（T+1 open → close）回测验证。

**Architecture:** Python 因子/ML 流水线（akshare + 自爬股吧 + LightGBM + 自研回测）+ MySQL 落盘 + Next.js 展示层（/predictions 用户页 + /admin/predictions 管理页）。周全量重训 + 日推理 + 周回测。

**Tech Stack:** akshare 1.x + requests + BeautifulSoup（股吧自爬）+ pandas + pandas-ta + scikit-learn + LightGBM + MySQL（Prisma 共享，pymysql）+ Next.js 15 + Ant Design 5 + ECharts。

---

## 背景

A 股市场作为典型的政策驱动与散户/游资参与度极高的市场，次日（以及极短线）的股价波动受到以下 5 类因素的影响：

1. **股吧情绪**：散户讨论热度、NLP 情感倾向
2. **量价技术**：尾盘动量、振幅、量比、超买超卖
3. **资金流**：主力/散户净流入、龙虎榜、两融变动
4. **外部**：板块β、美股期货
5. **A 股特色**：监管函/问询函/重点监控、龙虎席位属性（游资/机构/拉萨）、盘后公告、连板率/炸板率等市场情绪周期、融券异动与筹码峰

Phase 11 把上述因素整合为 **39 个特征**，构建 3 分类的 T+1 强度预测模型，并用 T+1 open → close 超短线回测验证策略可行性。本阶段**不**做仓位管理、调仓优化、风控（这些归 Phase 6 回测引擎）。

---

## Global Constraints

- **GC-1 时序严格**：所有 T 日特征**截止 T 日 15:00 收盘**；T+1 实际涨跌幅作为 label，**绝不**混入 T 日 features。
- **GC-2 股票池**：流动性 Top 1000（过去 20 日均成交额），**周日刷新**，周内不变。
- **GC-3 数据源**：akshare 1.x 为主（龙虎榜/两融/板块/资金流/美股期货/公告），股吧**自爬东财** JSON API + HTML 详情 fallback。
- **GC-4 模型栈**：LightGBM（主） + Logistic Regression（baseline）；不引入神经网络/Transformer。
- **GC-5 训练节奏**：每周日全量重训（滚动 12 月窗口），每日 17:00 推理 T+1。
- **GC-6 预测目标**：T+1 open / T close - 1 → 3 分类（strong >+3% / mid [-1%,+3%] / weak <-1%）。
- **GC-7 评价指标**：模型层 accuracy/macro-F1/AUC_strong；策略层 sharpe/max_drawdown/win_rate/hit_rate_strong。
- **GC-8 不修改 Python 老脚本**（data采集/选股器/回测相关已有 Python）。
- **GC-9 不引入新数据库**：复用 Prisma + **MySQL**（`stock_platform` @ localhost:3306，见 `platform/.env` DATABASE_URL），仅新增表。Python 端用 `pymysql`。列名沿用 Prisma 默认 camelCase。
- **GC-10 权限沿用**：admin 操作需 `report:config`；用户查看需 `report:export`。**不**新增权限码。
- **GC-11 不动 Phase 10b/c 已完成代码**（error 中间件、cron 调度、报告路由）；向后兼容验证为 Phase 10b E2E 8/8 PASS。
- **GC-12 不修改任何 schema 已存在的表**（CollectionJob / User / Role）；仅追加新表。

---

## §1 整体架构

```
┌─────────────────────────────────────────────────────────────────────┐
│              Python 因子 / ML / 回测流水线 │
│                                                                     │
│  ┌─────────┐   ┌──────────┐   ┌──────────┐   ┌──────────┐         │
│  │ 股吧爬虫 │ │ akshare   │   │ 量价计算 │   │ 因子计算 │         │
│  │ (T 日 │ → │ 龙虎榜/  │ → │ RSI/KDJ/ │ → │ 39 因子   │ →       │
│  │收盘后) │   │ 两融/板块 │ │ 量比/振幅 │ │ Z-score │         │
│  └────┬────┘   └────┬──────┘   └────┬──────┘   └────┬─────┘         │
│       │             │              │              │                 │
│       ▼             ▼              ▼              ▼                 │
│   ┌─────────────────────────────────────────────────────┐          │
│   │ MySQL stock_platform + Parquet (factor矩阵)         │          │
│   └─────────────────────────────────────────────────────┘          │
│                       │                                            │
│                       ▼ │
│   ┌─────────────────────────────────────────────────────┐          │
│   │  LightGBM 3-class 训练 (周日) → model artifact       │          │
│   │  Logistic Regression baseline (同日训)                │          │
│   └─────────────────────────────────────────────────────┘          │
│                       │                                            │
│                       ▼                                            │
│   ┌─────────────────────────────────────────────────────┐          │
│   │  每日推理: T 日收盘后 → T+1 强度预测 → predictions 表 │          │
│   │  周日回测: walk-forward 12 月 → backtest_runs 表       │          │
│   └─────────────────────────────────────────────────────┘          │
└─────────────────────────────────────────────────────────────────────┘
 │
                              ▼ (Node JobManager 触发，Phase 10b 模式)
┌─────────────────────────────────────────────────────────────────────┐
│ Next.js 展示层                                     │
│  /predictions (用户)        /admin/predictions (admin)              │
│  - 每日 T+1 Top-N 预测    - 含 admin触发 retrain 按钮              │
│  - 因子贡献 SHAP          - 回测曲线 + 评估指标                      │
│  -连续强度概率分布        - 训练历史 / model 元信息 │
└─────────────────────────────────────────────────────────────────────┘
```

---

## §2 数据层

### §2.1 股票池（universe）

- 流动性 Top 1000：过去 20 个交易日均成交额降序
- **每周日刷新**（与训练同步），存 `stock_universe` 表
- 周内 universe 不变，避免周内样本偏差

### §2.2 数据源矩阵

| 数据 | 来源 | 接口 | 频率 |
|---|---|---|---|
| 基础日线 | 已有 parquet | `data/daily/*.parquet` | T+1 ready |
| 股吧帖子 | **自爬东财** | `guba.eastmoney.com/list,code.html` + JSON `/api/getData.ashx` | 每日 16:30 |
| 龙虎榜 | akshare | `stock_lhb_detail_em(start, end)` | 每日 16:30 |
| 两融余额 | akshare | `stock_margin_underlying_info_sz/sh` | 每日 16:30 |
| 板块行情 | akshare | `stock_board_industry_name_em` + `stock_board_concept_name_em` | 每日 16:30 |
| 主力/散户资金 | akshare | `stock_individual_fund_flow_rank` + `stock_individual_fund_flow` | 每日 16:30 |
| 美股期货 | akshare | `futures_global_em` | 每日 16:30 |
| 复权因子 | 已有 parquet | `data/adjust_factors/*.parquet` | T+1 ready |
| **监管函/问询函** | akshare | `stock_circular_an` + 上交所/深交所官网 | 每日 16:30 |
| **重点监控名单** | 上交所/深交所官网 | 自爬（每周公布） | 每周一 09:00 |
| **盘后公告** | akshare | `stock_notice_report`(cninfo) | 每日 16:30 |
| **龙虎席位归属** | 手工映射表 | `data/factors/seat_mapping.json` | 静态 + 季度更新 |
| **市场涨停/连板** | akshare | `stock_zt_pool_em` + `stock_zt_pool_strong_em` | 每日 16:30 |
| **融券余额** | akshare | `stock_margin_underlying_info_sz/sh` `rqye` | 每日 16:30 |

### §2.3 MySQL Schema（Prisma）

#### 现有表（不动）

`User`, `Role`, `Permission`, `UserRole`, `CollectionJob`, `ScreenerRun`, `Watchlist`, `WatchlistItem`, `Report`, `ReportArtifact`, `Session`（按 Phase 10c 后状态）。

#### 新增表

```sql
-- 股票池（周刷新）
CREATE TABLE stock_universe (
  week_start   TEXT NOT NULL,    -- YYYY-MM-DD（周一）
  code         TEXT NOT NULL,
  name         TEXT NOT NULL,
  avg_amt_20d  REAL,
  rank_in_universe INTEGER,
  PRIMARY KEY (week_start, code)
);

-- 股吧帖子
CREATE TABLE guba_posts (
  post_id        TEXT PRIMARY KEY,
  code           TEXT NOT NULL,
  post_time      TEXT NOT NULL,
  title          TEXT,
  reply_count    INTEGER DEFAULT 0,
  read_count     INTEGER DEFAULT 0,
  user_id        TEXT,
  sentiment_score REAL,
  scraped_at     TEXT NOT NULL
);
CREATE INDEX idx_guba_posts_code_time ON guba_posts(code, post_time);

-- 监管事件流
CREATE TABLE regulatory_events (
  event_id    TEXT PRIMARY KEY,
  code        TEXT,
  event_type  TEXT NOT NULL,    -- 'regulatory_letter' / 'inquiry' / 'monitor_list'
  event_date  TEXT NOT NULL,
  description TEXT,
  source      TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_regulatory_events_code_date ON regulatory_events(code, event_date);

-- 公告事件流
CREATE TABLE announcements (
  ann_id        TEXT PRIMARY KEY,
  code          TEXT NOT NULL,
  ann_time      TEXT NOT NULL,    -- ISO 8601（盘后 15:30 后）
  ann_type      TEXT NOT NULL,    -- 'reduction' / 'earnings' / 'acquisition' / 'investigation' / 'repurchase' / 'other'
  title         TEXT,
  summary       TEXT,
  sentiment_impact TEXT,         -- 'positive' / 'negative' / 'neutral'
  created_at    TEXT NOT NULL
);
CREATE INDEX idx_announcements_code_time ON announcements(code, ann_time);

-- 因子宽表
CREATE TABLE daily_factors (
  trade_date    TEXT NOT NULL,
  code          TEXT NOT NULL,
  factor_name   TEXT NOT NULL,
  factor_value  REAL,
  factor_zscore REAL,
  PRIMARY KEY (trade_date, code, factor_name)
);
CREATE INDEX idx_daily_factors_date ON daily_factors(trade_date);

-- 每日市场情绪（market-level 标量）
CREATE TABLE market_sentiment_daily (
  trade_date              TEXT PRIMARY KEY,
  limit_up_count          INTEGER,
  limit_down_count        INTEGER,
  consecutive_max         INTEGER,
  blast_rate              REAL,
  yesterday_lu_avg_ret    REAL,
  monitor_list_count      INTEGER,
  created_at              TEXT NOT NULL
);

-- 每日预测
CREATE TABLE predictions (
  trade_date     TEXT NOT NULL,
  code           TEXT NOT NULL,
  pred_class     TEXT NOT NULL,
  proba_strong   REAL NOT NULL,
  proba_mid      REAL NOT NULL,
  proba_weak     REAL NOT NULL,
  model_version  TEXT NOT NULL,
  top_features   TEXT,
  created_at     TEXT NOT NULL,
  PRIMARY KEY (trade_date, code)
);

-- 训练历史
CREATE TABLE model_artifacts (
  version            TEXT PRIMARY KEY,
  train_start        TEXT NOT NULL,
  train_end          TEXT NOT NULL,
  train_date         TEXT NOT NULL,
  accuracy           REAL,
  macro_f1           REAL,
  feature_importance TEXT,
  artifact_path      TEXT NOT NULL,
  is_active          INTEGER DEFAULT 0
);

-- 回测运行
CREATE TABLE backtest_runs (
  run_id        TEXT PRIMARY KEY,
  start_date    TEXT NOT NULL,
  end_date      TEXT NOT NULL,
  model_version TEXT NOT NULL,
  total_return  REAL,
  sharpe        REAL,
  max_drawdown  REAL,
  hit_rate      REAL,
  detail_path   TEXT
);

-- 因子目录
CREATE TABLE factor_catalog (
  factor_name TEXT PRIMARY KEY,
  dimension   TEXT NOT NULL,    -- 'sentiment' | 'technical' | 'capital' | 'external' | 'a_share_specific'
  formula     TEXT,
  source      TEXT,
  enabled     INTEGER DEFAULT 1,
  created_at  TEXT NOT NULL
);
```

### §2.4 数据新鲜度规则

| 时间 | 动作 |
|---|---|
| T+1 日 16:00 | 东财/akshare 当日数据全部到位 |
| T+1 日 16:00 | 抓盘后公告（早于因子计算） |
| T+1 日 16:30 | Python 流水线启动：抓数据 → 算因子 → 推理 T 日预测 |
| T+1 日 17:00 前 | 全部写入 MySQL，前端可见 |
| 周日 10:00 | 重算 universe（流动性 Top 1000） |
| 周日 10:30 | 重训 LightGBM |
| 周日 12:00 | walk-forward 回测 |
| 每周一 09:00 | 抓重点监控名单 |

### §2.5 防泄漏护栏

- 所有 T 日数据**严格截止 15:00 收盘**：股吧爬虫只取 `post_time < T15:00` 的帖子
- 公告：拉取 `ann_time` 严格 ≥ 15:30 且 ≤ 当日 23:59 的公告作为「T 日盘后」
- T+1 实际涨跌幅在 T+1 日 15:00 后才填入 labels 表，**绝不**让 T+1 数据混入 T 日 features
- `factor_catalog` 每条因子登记 `cutoff_time`（默认 15:00），流水线 assert 检查

---

## §3 因子库（39 个）

### §3.1 情绪因子（6 个，来源：股吧）

| 因子 | 公式 | 窗口 | 直觉 |
|---|---|---|---|
| `post_vol_5d` | Σ post_count | 5d | 讨论热度绝对量 |
| `post_vol_chg_5d` | (post_vol_5d - mean(post_vol_20d)) / std(post_vol_20d) | 5d vs 20d | 热度突变（Z-score） |
| `reply_ratio_5d` | reply_count / post_count | 5d | 单一事件争议强度 |
| `read_vol_5d` | Σ read_count | 5d | 静默关注度 |
| `sentiment_score_5d` | mean(sentiment_score) | 5d | NLP 看多占比 |
| `sentiment_extreme` | abs(zscore) > 2σ → 1, else 0 | 5d | 情绪极值标记 |

### §3.2 量价因子（8 个，来源：日线/分钟）

| 因子 | 公式 |
|---|---|
| `amplitude` | (high - low) / close |
| `volume_ratio` | volume / mean(volume_20d) |
| `turnover_pct` | volume / float_shares |
| `rsi_6` | 6 日 RSI |
| `kdj_k` / `kdj_j` | KDJ 指标 K/J 值 |
| `upper_shadow_ratio` | (high - max(open,close)) / amplitude |
| `close_momentum_20d` | close / close.shift(20) - 1 |

注：`intraday_momentum_30m`（尾盘 30 分钟动量）仅 10 只有分钟数据的股票可用，单独标记 `data_coverage='partial'`，本阶段**不**纳入主因子库。

### §3.3 资金流因子（6 个，来源：akshare 龙虎榜/资金流/两融）

| 因子 | 公式 | 备注 |
|---|---|---|
| `main_capital_flow_5d` | Σ 主力净流入 | 5d 累计 |
| `retail_capital_flow_5d` | Σ 小单净流入 | 5d 累计 |
| `main_to_retail_ratio` | main / (main + retail) | 主力占比 |
| `lhb_present_5d` | 5 日内是否上过龙虎榜 | 二值 |
| `lhb_net_buy_5d` | 近 5 日龙虎榜净买入（仅上榜日有值） | NaN 容忍 |
| `margin_balance_chg_5d` | (融资余额_T - 融资余额_T-5) / 融资余额_T-5 | 两融变动 |

### §3.4 外部因子（4 个，来源：板块/美股期货）

| 因子 | 公式 |
|---|---|
| `sector_momentum_5d` | 行业板块 5d 涨跌幅（akshare `stock_board_industry_name_em`） |
| `sector_volume_amp` | 板块当日成交额 / 20d 均 |
| `us_futures_overnight` | 美股期货（T-1 收盘 → T 开盘前）涨跌幅 |
| `industry_beta_20d` | 个股 20d return 对行业指数回归系数 |

### §3.5 A 股生态因子（15 个，来源：监管/公告/席位/市场情绪）

**监管类（2）**

| 因子 | 公式 | 直觉 |
|---|---|---|
| `has_regulatory_letter_5d` | 5 日内是否收监管函/问询函 | "核按钮"预警 |
| `in_monitor_list_recent` | 是否在最近一期监控名单 | 高位股崩盘概率 |

**龙虎席位细化（3 个，扩展 `lhb_*`）**

| 因子 | 公式 | 直觉 |
|---|---|---|
| `seat_mainforce_ratio` | 知名游资席位净买入 / 龙虎榜总净买入 | 游资 vs 机构 |
| `seat_retail_lhasa_ratio` | 拉萨天团席位占比 | 散户接盘 |
| `seat_top1_concentration` | 买一金额 / 买一到买五总和 | "独食"风险 |

席位映射：`data/factors/seat_mapping.json`，每季度手动维护更新。

**盘后公告事件（4）**

| 因子 | 公式 | 直觉 |
|---|---|---|
| `has_reduction_5d` | 5 日内是否有大股东减持公告 | 硬利空 |
| `has_earnings_surprise_pos_5d` | 业绩预增/扭亏 | 硬利好 |
| `has_acquisition_5d` | 重组/并购公告 | 利好但复牌波动大 |
| `has_investigation_5d` | 证监会立案调查 | ST 风险 |

每条公告 NLP 分类 → `ann_type`，5d 窗口聚合 → 因子。

**市场情绪周期（4，market-level 标量 — 所有股同值）**

| 因子 | 公式 | 直觉 |
|---|---|---|
| `mkt_limit_up_count` | 当日涨停家数 | 赚钱效应 |
| `mkt_blast_rate` | 当日炸板率（触板未封） | 接力情绪 |
| `mkt_yesterday_lu_avg_ret` | 昨日涨停股今日平均收益 | 追高友好度 |
| `mkt_consecutive_max` | 当日最高连板数 | 空间板高度 |

存于 `market_sentiment_daily`，每日 16:30 计算一次；因子计算时按 `trade_date` JOIN 到每只股票。

**融券异动 + 筹码（2）**

| 因子 | 公式 | 直觉 |
|---|---|---|
| `margin_short_chg_5d` | (融券余额_T - 余额_T-5) / 余额_T-5 | 看空资金涌入 |
| `price_to_recent_high_pct` | (close - high_60d) / high_60d | 距 60 日高点比例（替代上方套牢盘） |

### §3.6 因子标准化

每个因子在写入 `daily_factors` 前：
1. **Winsorize**：截断到 [1%, 99%] 分位数（防极值）
2. **Z-score**：滚动 60 日窗口标准化（避免 look-ahead 引入未来信息）
3. 缺失值：股吧无数据的次新股 → NaN（LightGBM 原生支持）

### §3.7 单因子评估（IC/IR）

```
对于每个因子 f：
  IC_t = SpearmanRankCorr(f_zscore[T-1], return_T)
  IR = mean(IC_t) / std(IC_t)  # over lookback 252 个交易日

判断阈值：
  |IC_mean| > 0.03     → 显著因子
  IR > 0.5             → 优良因子
  IC 序列正负反转       → 失效因子（标记 factor_catalog.enabled=0）
```

### §3.8 特征工程管线

```
T 日 16:30 触发：
  1. 抓 T 日所有原始数据 → 原始事实表
  2. 按 §3.1-3.5 公式计算所有因子原始值
  3. Winsorize + 滚动 60d Z-score → daily_factors 写入
  4. 关联 label (T 日实际涨幅) → 训练集

周日触发：
  5. 重跑整个 12 月回填 → 更新所有 daily_factors + 训练集
  6. 训练 LightGBM（详见 §4）
```

---

## §4 ML 模型

### §4.1 Label 定义

```
label_T = sign_class(T+1_return)
where T+1_return = (T+1_open / T_close) - 1
```

**3 分类阈值**：
- `strong`: T+1_return > +3%
- `mid`:    -1% ≤ T+1_return ≤ +3%
- `weak`:   T+1_return < -1%

### §4.2 训练集构造

| 项目 | 规则 |
|---|---|
| 训练窗口 | 滚动过去 12 个月（约 240 交易日） |
| Universe | 训练起始日的 liquidity top 1000 |
| 样本量 | ≈ 240d × 1000 股 = 240k 行 |
| 样本权重 | 时间衰减 exp(-λ × age_days)，λ=1/180 |
| Train/Val 划分 | **时序严格**：前 10 个月 train，后 2 个月 val，**不打乱** |
| 缺失值 | LightGBM 原生 NaN 容忍 |
| 类别不平衡 | `class_weight='balanced'` 或 sample_weight 调节 |

### §4.3 模型

**主模型**：LightGBM `LGBMClassifier`
```python
LGBMClassifier(
  objective='multiclass',  # 3 类原生
  num_class=3,
  n_estimators=500,
  learning_rate=0.05,
  max_depth=6,
  num_leaves=31,
  min_child_samples=50,
  colsample_bytree=0.8,
  subsample=0.8,
  random_state=42,
)
```

**Baseline**：Logistic Regression
```python
LogisticRegression(
  multi_class='multinomial', penalty='l2', C=1.0, max_iter=1000
)
```

### §4.4 训练流程（周日触发）

```
1. 构建 train_set_v{date}:
   - 拉取过去 12 月 daily_factors (trade_date, code, factor_zscore)
   - 关联 labels (T+1 return → class)
   - 应用 sample_weight 时间衰减
2. 拟合 LightGBM: fit(X_train, y_train, sample_weight=w_train)
3. 验证:
   pred_val = predict_proba(X_val)
   metrics = {
     accuracy, macro_f1, log_loss,
     per_class_precision/recall,
     auc_ovr_strong,
   }
4. 全量 refit: 在 train+val 上重训最终 model
5. 序列化: artifact_path = 'data/factors/models/{version}.cbm'
   model_artifacts INSERT (is_active=0, 旧模型 is_active=0)
6. SHAP 计算:
   shap_values = shap.TreeExplainer(model).shap_values(X_val)
   保存 top_features JSON 到 model_artifacts.feature_importance
```

### §4.5 推理流程（每个交易日 16:30 触发）

```
1. 拉取今日 daily_factors (trade_date=T, code IN universe)
2. 加载 is_active=1 的 model artifact
3. pred_proba = model.predict_proba(X_today)  # shape (N, 3)
4. 写入 predictions 表:
   (trade_date=T, code, pred_class=argmax, proba_strong, proba_mid, proba_weak,
    model_version, top_features=[])
5. 暴露给 Node:
   GET /api/predictions?date=T → Top-N 按 proba_strong 排序
```

### §4.6 评估指标矩阵

| 指标 | 阈值 | 含义 |
|---|---|---|
| macro F1 | > 0.40 | 整体多类平衡 |
| AUC(strong) | > 0.55 | strong 类的判别力 |
| accuracy | > 0.45 | 3 类随机 33% |
| log_loss | < 1.05 | 概率校准 |

### §4.7 模型治理

- 每个 `version` 不可变（artifact + DB 记录对应）
- `is_active` 标记当前生效模型，**仅一个**
- 上线前比较 `model_artifacts.feature_importance` 与上一版本，突变 top5 因子 → 人工审核（仅记录，不阻断）
- 不做 A/B 测试（本地单实例）；改用 train/val 严格隔离

---

## §5 超短线回测引擎

### §5.1 策略定义（v1 主策略）

```
策略名: 'open_close_topN_strong_v1'

每日 T 日 16:30（流水线完成后）：
  1. 读取 predictions 表（T 日生成）
  2. 过滤: code IN stock_universe
  3. 过滤: code NOT IN regulatory_events（监管函命中 → 排除，规避"核按钮"）
  4. 过滤: code NOT IN monitor_list（监控名单 → 排除）
  5. 过滤: proba_strong > 阈值（默认 0.5）
  6. 排序: 按 proba_strong 降序，取 Top-N（默认 20）

每日 T+1 日 09:30：
  7. 集合竞价后以 open 价等权买入 Top-N
  8. 跳过规则：
     - 涨停附近 (open ≥ prev_close * 1.097)
     - 一字板/停牌 (open=high=low 或 volume=0)
  9. 滑点 0.1% + 佣金 万 3 单边

每日 T+1 日 15:00：
  10. 以 close 价卖出全部持仓
  11. 当日 PnL = (close - open) / open - 2 × 0.1% - 2 × 0.03%
```

### §5.2 多策略变体（v1 同步跑 5 个）

| ID | 描述 | 用途 |
|---|---|---|
| `topN_5` | Top-5 by proba_strong | 集中 |
| **`topN_20`** | **Top-20（默认主策略）** | **基准** |
| `topN_50` | Top-50 | 分散 |
| `threshold_0.6` | proba_strong > 0.6 全部 | 阈值 |
| `long_short_v1` | Top-10 strong long + Top-10 weak short | 多空对冲（假设可融券） |

### §5.3 回测周期：Walk-forward 12 月

```
Month-12 ... Month-3 | Month-2 ... Month-1 | 当前位置
       Train           |        Val          | Live inference
每个月重训 model_version，评估它「未见过」的数据。
输出: model_version × 评估区间 → (return, sharpe, hit_rate, ...)
```

### §5.4 PnL 计算

```python
def daily_pnl(date, strategy_cfg):
    preds = predictions[date]  # Top-N by proba_strong
    next_day_open = parquet[d+1]['open']
    next_day_close = parquet[d+1]['close']

    trades = []
    for code in preds:
        if is_limit_up(code, next_day_open): continue
        if is_suspended(code): continue
        buy_price = next_day_open * (1 + SLIPPAGE)
        sell_price = next_day_close * (1 - SLIPPAGE)
        ret = (sell_price / buy_price) - 1 - 2 * COMMISSION
        trades.append(ret)

    if not trades: return 0.0
    return mean(trades)  # 等权
```

### §5.5 评估指标

| 指标 | 公式 | 健康阈值 |
|---|---|---|
| Cumulative Return | Π(1 + daily_pnl) - 1 | > 0 |
| Annualized Return | (1 + cum)^(252/trading_days) - 1 | > 15% |
| Sharpe (年化) | mean(daily_pnl) / std(daily_pnl) × √252 | > 1.5 |
| Max Drawdown | max(peak - trough)/peak | < 15% |
| Win Rate | count(ret > 0) / count(ret) | > 55% |
| Hit Rate (strong) | count(actual_strong) / count(pred_strong) | > 50% |
| Avg Gain/Trade | mean(ret > 0) | > 0.5% |
| Avg Loss/Trade | mean(ret < 0) | > -0.5% |

### §5.6 输出

`backtest_runs` 表 + `data/factors/backtest/{run_id}/`：
- `equity_curve.parquet`: 每策略累计净值
- `daily_pnl.parquet`: 每日 PnL
- `trades.parquet`: 每笔交易明细（date, code, open, close, ret, skip_reason）
- `metrics.json`: 评估指标

### §5.7 过拟合护栏

- Walk-forward 强制（每个 model_version 只评估未训练区间）
- 策略参数固定，不做 grid search
- 不允许排除亏损日
- 样本外 3 个月留作「冻结测试集」（仅看，不参与任何优化）

---

## §6 Node 集成 + 前端展示

### §6.1 新增 Node API 路由

| 路由 | 方法 | 权限 | 作用 |
|---|---|---|---|
| `/api/predictions` | GET | `report:export` | 今日 Top-N 预测列表 |
| `/api/predictions/[code]` | GET | `report:export` | 单股历史预测记录 |
| `/api/predictions/factors/[code]` | GET | `report:export` | 单股 39 因子详情 |
| `/api/admin/predictions` | GET | `report:config` | admin 概览 |
| `/api/admin/predictions/retrain` | POST | `report:config` | 触发周日重训 |
| `/api/admin/predictions/backtest` | POST | `report:config` | 触发回测 |
| `/api/admin/factors` | GET | `report:config` | 因子目录 + IC/IR 报告 |

### §6.2 新增前端页面

| 页面 | 路径 | 权限 | 组件 |
|---|---|---|---|
| 用户预测 | `/predictions` | `report:export` | Top-N 列表 + 因子贡献条形图（SHAP top5）|
| 预测详情 | `/predictions/[code]` | `report:export` | 单股历史预测 vs 实际，胜率曲线 |
| **Admin 概览** | `/admin/predictions` | `report:config` | 模型版本历史 + 回测曲线 + 评估指标 |
| **Admin 因子库** | `/admin/factors` | `report:config` | 因子目录 + IC/IR + 启用/禁用 |
| **Admin 重训/回测** | `/admin/predictions/operations` | `report:config` | 触发按钮 + 运行历史 |

### §6.3 数据流

```
Python pipeline (本地 cron + JobManager 触发)
  ↓ 写 MySQL stock_platform predictions 表
Node /api/predictions (Prisma 读 predictions)
  ↓ 返回 JSON
React /predictions 页 + /admin/predictions 页
```

### §6.4 Python → Node 数据契约（Prisma schema 追加）

```prisma
model Prediction {
  tradeDate      String
  code           String
  predClass      String   // 'strong' | 'mid' | 'weak'
  probaStrong    Float
  probaMid       Float
  probaWeak      Float
  modelVersion   String
  topFeatures    String?
  createdAt      DateTime
  @@id([tradeDate, code])
}

model ModelArtifact {
  version            String   @id
  trainStart         String
  trainEnd           String
  trainDate          String
  accuracy           Float?
  macroF1            Float?
  featureImportance  String?
  artifactPath       String
  isActive           Int      @default(0)
}

model BacktestRun {
  runId          String   @id
  startDate      String
  endDate        String
  modelVersion   String
  totalReturn    Float?
  sharpe         Float?
  maxDrawdown    Float?
  hitRate        Float?
  detailPath     String?
}

model FactorCatalog {
  factorName     String   @id
  dimension      String   // 'sentiment' | 'technical' | 'capital' | 'external' | 'a_share_specific'
  formula        String?
  source         String?
  enabled        Int      @default(1)
  createdAt      DateTime
}

model StockUniverse {
  weekStart      String
  code           String
  name           String
  avgAmt20d      Float?
  rankInUniverse Int?
  @@id([weekStart, code])
}

model GubaPost {
  postId         String   @id
  code           String
  postTime       String
  title          String?
  replyCount     Int       @default(0)
  readCount      Int       @default(0)
  userId         String?
  sentimentScore Float?
  scrapedAt      DateTime
  @@index([code, postTime])
}

model RegulatoryEvent {
  eventId    String   @id
  code       String?
  eventType  String
  eventDate  String
  description String?
  source     String?
  createdAt  DateTime
}

model Announcement {
  annId           String   @id
  code            String
  annTime         String
  annType         String
  title           String?
  summary         String?
  sentimentImpact String?
  createdAt       DateTime
}

model MarketSentimentDaily {
  tradeDate             String   @id
  limitUpCount          Int?
  limitDownCount        Int?
  consecutiveMax        Int?
  blastRate             Float?
  yesterdayLuAvgRet     Float?
  monitorListCount      Int?
  createdAt             DateTime
}
```

> **注**：GC-12 仅追加新表，**不修改**已有表结构。

---

## §7 调度 / 运维

### §7.1 JobManager 任务清单（沿用 Phase 10b 的 instrumentation + cron 模式）

| Job 名 | Cron | 触发 | 任务 |
|---|---|---|---|
| `factor_ingest_announcements` | `0 16 * * 1-5` | 工作日 16:00 | 抓盘后公告（早于因子计算） |
| `factor_ingest_daily` | `30 16 * * 1-5` | 工作日 16:30 | 抓 akshare + 股吧 |
| `factor_compute_daily` | `45 16 * * 1-5` | 工作日 16:45 | 算 39 因子 + Z-score + 写 daily_factors |
| `factor_predict_daily` | `0 17 * * 1-5` | 工作日 17:00 | 加载 active model，推理 T+1，写 predictions |
| `factor_refresh_universe` | `0 10 * * 0` | 周日 10:00 | 重算流动性 Top 1000 |
| `factor_retrain_weekly` | `30 10 * * 0` | 周日 10:30 | 训 LightGBM + LR，写 model_artifacts，is_active=1 |
| `factor_backtest_weekly` | `0 12 * * 0` | 周日 12:00 | walk-forward 12 月回测 + 写 backtest_runs |
| `factor_ingest_monitor_list` | `0 9 * * 1` | 周一 09:00 | 抓重点监控名单 |

### §7.2 手动触发（admin 通过 `/admin/predictions/operations` 页）

- `POST /api/admin/predictions/retrain` → 立即跑 `factor_retrain_weekly`
- `POST /api/admin/predictions/backtest` → 立即跑 `factor_backtest_weekly`

### §7.3 失败处理

| 阶段 | 失败行为 |
|---|---|
| akshare 接口 5xx | 3 次指数退避重试；仍失败 → 用最近一次成功数据 + stderr 告警日志 |
| 股吧爬虫 429/封 IP | 退避 5min × 3，切换 user-agent，失败 → 该日 guba_posts 留空（其他因子照算） |
| 模型推理异常 | 该日 predictions 不写，**前一日预测保留可见**（不删除） |
| 训练失败 | model_artifacts INSERT 失败行（accuracy=NULL），is_active 不变 |
| 回测失败 | backtest_runs INSERT 失败行（metrics=NULL），不影响模型/预测 |

### §7.4 数据保留

- `guba_posts`: 全量保留（估算 ~50k/日 × 365 = 18M 行/年）
- `daily_factors`: 保留 5 年（超出后移到 `archive/`）
- `predictions`: 全量
- `model_artifacts`: 全量
- `backtest_runs`: 全量

### §7.5 资源预估

- LightGBM 训练：240k 样本 × 39 特征 × 500 树 ≈ 30s（CPU）
- 推理：1000 股 × 39 特征 ≈ 50ms
- 回测 12 月 × 5 策略 × 1000 股/日 ≈ 2min
- 总磁盘：< 5 GB / 年

---

## §8 验收标准（12 项）

| # | 项 | 期望 |
|---|---|---|
| 1 | 股吧爬虫 E2E（1 股 × 7 日） | ≥ 100 帖入库，0 个 5xx |
| 2 | akshare 4 类接口 | 龙虎榜/两融/板块/美股期货 全部 200 |
| 3 | 39 因子计算 | daily_factors 当日新增行数 = 39 × universe_size |
| 4 | Z-score 验证 | 当日新增行的 std ≈ 1（[0.9, 1.1]） |
| 5 | IC/IR 评估 | ≥ 10 因子 \|IC_mean\| > 0.03，≥ 5 因子 IR > 0.5 |
| 6 | LightGBM 训练 | model_artifacts 新增 1 行，artifact 落盘 |
| 7 | T+1 推理 | predictions 新增 N 行（N = universe），每行 3 类概率和 = 1.0±0.001 |
| 8 | Top-N 选股 + 监管排除 | Top-20 中 0 个监管函命中股 |
| 9 | 回测 5 策略 | backtest_runs 新增 5 行，每行 detail parquet 落盘 |
| 10 | 评估指标 | topN_20 annualized_return > 0（v1 软阈值） |
| 11 | tsc + build + 新 E2E | TSC exit 0，build exit 0，Phase 11 E2E 7/7 PASS |
| 12 | Phase 10b E2E 向后兼容 | 8/8 PASS（验证 error middleware + 老路由未受影响） |

---

## §9 文件清单

### 新建（Python）

- `scripts/factor_pipeline/__init__.py`
- `scripts/factor_pipeline/ingest.py`（akshare + 公告 + 监管 + 监控名单）
- `scripts/factor_pipeline/guba_scraper.py`（东财 JSON API + HTML 详情）
- `scripts/factor_pipeline/compute_factors.py`（39 因子 + Winsorize + Z-score）
- `scripts/factor_pipeline/sentiment.py`（NLP：snownlp 或 jieba + 关键词）
- `scripts/factor_pipeline/train.py`（LightGBM + LR）
- `scripts/factor_pipeline/predict.py`
- `scripts/factor_pipeline/backtest.py`（5 策略 walk-forward）
- `scripts/factor_pipeline/universe.py`（流动性 Top 1000）
- `scripts/factor_pipeline/db.py`（pymysql helper）
- `scripts/factor_pipeline/seat_mapping.json`（手工维护）
- `scripts/factor_pipeline/announcement_classifier.py`（关键词分类）
- `scripts/factor_pipeline/e2e.py`（验收脚本）
- `requirements.txt` 追加：`lightgbm`、`scikit-learn`、`snownlp`、`jieba`、`shap`、`pandas-ta`

### 新建（Next.js）

- `platform/src/lib/factor-db.ts`（Prisma helper）
- `platform/src/lib/factor-types.ts`（39 因子 + 类型定义）
- `platform/src/app/api/predictions/route.ts`
- `platform/src/app/api/predictions/[code]/route.ts`
- `platform/src/app/api/predictions/factors/[code]/route.ts`
- `platform/src/app/api/admin/predictions/route.ts`
- `platform/src/app/api/admin/predictions/retrain/route.ts`
- `platform/src/app/api/admin/predictions/backtest/route.ts`
- `platform/src/app/api/admin/factors/route.ts`
- `platform/src/app/predictions/page.tsx` + `predictions/[code]/page.tsx`
- `platform/src/app/admin/predictions/page.tsx` + `admin/predictions/operations/page.tsx` + `admin/factors/page.tsx`
- 导航菜单追加 `/predictions`、`/admin/predictions`

### 修改

- `platform/prisma/schema.prisma`（追加 8 张新表，不动已有）
- `platform/src/middleware.ts`（如未注册 `/predictions` 路由权限）
- `platform/src/lib/job-manager.ts`（追加 8 个 job）
- `package.json` / `requirements.txt`（新增依赖）

### 不修改

- 任何 Phase 5/8/10a/b/c 已完成代码（向后兼容验证项 #12 保证）

---

## §10 风险与已知限制

1. **股吧反爬**：东财 `/api/getData.ashx` 偶发 429/封 IP，需退避 + UA 轮换。降级：当日 guba_posts 留空，其他因子照算（partial degradation）。
2. **席位映射维护成本**：`seat_mapping.json` 需每季度人工更新，遗漏席位 → 该日 `seat_*` 因子归 0（不阻塞其他因子）。
3. **akshare 接口稳定性**：akshare 1.x 在 akshare 大版本升级时偶发字段重命名。降级：日志告警 + 用 last successful 数据。
4. **公告 NLP 分类精度**：基于关键词的简单分类（jieba 分词 + 词袋），误分类率 5-10%。下游因子（`has_reduction_5d` 等）容忍误差。
5. **新闻联播识别**：v1 不接入新闻联播 NLP（成本高、ROI 低）；`news_impact` 因子留 Phase 12。
6. **筹码峰数据**：v1 用 `price_to_recent_high_pct` 替代上方套牢盘密度（非完整筹码峰）；完整数据需通达信客户端，付费。
7. **多空对冲**：`long_short_v1` 假设可融券，实际 A 股融券标的小 + 利率高，策略可能不可执行。v1 仅做学术验证。
8. **过拟合风险**：39 因子 + 240k 样本 → 模型可能过拟合。Walk-forward + 冻结测试集 + 因子 IC/IR 筛选是主要防线。
9. **数据迟到**：16:30 后还有美股期货夜盘数据更新，但 v1 只用 T-1 收盘数据规避。
10. **停牌股处理**：回测跳过停牌股，但训练集包含停牌股的因子（用最近一日 valid 数据 fill）；可能导致 survivorship bias。Phase 12 改进。

---

## §11 不在本阶段做

- 仓位管理、调仓优化、风控规则（Phase 6 回测引擎）
- 完整通达信筹码峰数据（需付费）
- 新闻联播 NLP（成本/ROI 不划算）
- 实时盘中预测（v1 仅 T 日收盘后预测 T+1）
- 多账户/多策略并行执行
- Web 端模型参数调优界面
- Phase 10b/c 已完成代码重构

---

> **Spec complete and saved.** Ready for user review, then transition to writing-plans.