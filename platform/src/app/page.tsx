import Link from "next/link";
import { BrandMark } from "@/components/BrandMark";
import { ResearchCanvas } from "@/components/landing/ResearchCanvas";

interface FeatureDef {
  title: string;
  copy: string;
  spec: string;
}

const FEATURES: FeatureDef[] = [
  {
    title: "全量行情数据",
    copy: "覆盖沪深北交易所的日线、复权因子与分钟行情，按日增量更新。Parquet 存放本地，DuckDB 直接查询，不必等待数据导出。",
    spec: "日线 · 复权因子 · 5/10 分钟线"
  },
  {
    title: "条件选股器",
    copy: "按行业、估值与技术指标组合筛选标的，快速把五千只股票缩小到值得细看的一小撮。",
    spec: "基本面 · 技术面 · 主题筛选"
  },
  {
    title: "因子分析",
    copy: "IC/IR 序列、分层收益、相关性矩阵与覆盖率一屏可查，先验证信号是否稳定，再投入策略。",
    spec: "IC / IR · 分层 · 相关性"
  },
  {
    title: "回测引擎",
    copy: "配置策略与时间区间运行回测，对照净值曲线与回撤，比较不同参数下的真实表现。",
    spec: "净值曲线 · 最大回撤 · 批量对比"
  },
  {
    title: "预测与模型管理",
    copy: "训练并版本化 LightGBM 与逻辑回归模型，保存特征重要性与评估指标，追踪每日预测结果。",
    spec: "模型版本 · 指标 JSON · 预测跟踪"
  },
  {
    title: "实时行情与任务调度",
    copy: "WebSocket 推送实时报价，采集任务支持手动触发与定时调度，运行日志随时可查。",
    spec: "WS 推送 · 定时采集 · 日志追踪"
  }
];

interface WorkflowDef {
  index: string;
  title: string;
  copy: string;
}

const WORKFLOW: WorkflowDef[] = [
  {
    index: "01",
    title: "采集入库",
    copy: "股票列表、日线、分钟线与复权因子按计划增量采集，失败自动重试，采集进度与日志在采集管理中逐条可查。"
  },
  {
    index: "02",
    title: "筛选研究",
    copy: "先用选股器缩小范围，再在数据浏览里逐只核对 K 线与估值，用因子分析确认信号在不同区间是否成立。"
  },
  {
    index: "03",
    title: "回测验证",
    copy: "把想法配置成可复现的回测，观察净值曲线、回撤与不同参数的表现，把直觉变成有据可依的结论。"
  },
  {
    index: "04",
    title: "预测跟踪",
    copy: "训练并保存预测模型，持续跟踪每日预测与命中情况，把有效的流程沉淀下来重复使用。"
  }
];

interface DataSpecDef {
  key: string;
  label: string;
  value: string;
}

const DATA_SPECS: DataSpecDef[] = [
  { key: "universe", label: "标的范围", value: "沪深北 A 股 4,929 只，含名称、行业、上市日期与状态" },
  { key: "daily", label: "日线行情", value: "开高低收、成交量/额、换手率、PE/PB/PS 等 15 项字段，最早追溯到 2000 年" },
  { key: "adjust", label: "复权因子", value: "逐只股票的除权除息因子表，按日期对齐" },
  { key: "minute", label: "分钟行情", value: "5 分钟与 10 分钟 K 线，支持盘中实时推送" },
  { key: "model", label: "模型产物", value: "LightGBM / 逻辑回归模型文件与评估指标，版本化保存" }
];

export default function LandingPage() {
  return (
    <main className="landing">
      <header className="landing-nav">
        <div className="landing-nav-inner">
          <Link href="/" className="landing-brand">
            <BrandMark size={34} />
            <span>
              A 股数据平台
              <small>量化研究终端</small>
            </span>
          </Link>
          <nav className="landing-nav-links" aria-label="页面导航">
            <a href="#capabilities">功能</a>
            <a href="#workflow">工作流</a>
            <a href="#data">数据</a>
          </nav>
          <div className="landing-nav-actions">
            <Link href="/login" className="btn btn-primary btn-sm">
              登录工作台
            </Link>
          </div>
        </div>
      </header>

      <section className="hero-grid">
        <div className="hero-copy">
          <h1 className="hero-title">
            <span>把行情、因子和回测，</span>
            <span>放在同一张桌面上。</span>
          </h1>
          <p className="hero-lead">
            覆盖沪深北交易所的日线、复权因子与分钟行情，内置选股、因子分析、回测与预测管理。
            从数据采集到策略验证，不必在多个工具之间来回搬运。
          </p>
          <div className="hero-actions">
            <Link href="/login" className="btn btn-primary">
              进入工作台
            </Link>
            <a href="#capabilities" className="btn btn-ghost">
              了解功能
            </a>
          </div>
          <div className="hero-facts">
            <span>
              <strong>4,929</strong>只 A 股标的
            </span>
            <span>
              <strong>2000</strong>年起日线历史
            </span>
            <span>每日自动增量更新</span>
          </div>
        </div>

        <div className="hero-visual" aria-hidden="true">
          <div className="hero-board">
            <div className="board-head">
              <span className="board-title">
                <i />
                研究台面
              </span>
              <span className="board-chips">
                <span className="board-chip-label">日线</span>
                <span className="board-chip-label">因子</span>
                <span className="board-chip-label">回测</span>
              </span>
            </div>
            <ResearchCanvas />
          </div>
          <div className="board-float board-float-a">
            <div className="k">因子 IC · 20 日动量</div>
            <div className="v">0.42</div>
            <div className="sub">ICIR 1.86</div>
          </div>
          <div className="board-float board-float-b">
            <div className="k">回测净值</div>
            <div className="v">+18.6%</div>
            <div className="sub">最大回撤 -6.2%</div>
          </div>
        </div>
      </section>

      <section className="stats-band" aria-label="平台数据规模">
        <div className="stats-band-inner">
          <div className="stat-cell">
            <div className="stat-value">4,929</div>
            <div className="stat-label">覆盖 A 股标的</div>
          </div>
          <div className="stat-cell">
            <div className="stat-value">2000</div>
            <div className="stat-label">日线历史起点</div>
          </div>
          <div className="stat-cell">
            <div className="stat-value">15</div>
            <div className="stat-label">日线行情字段</div>
          </div>
          <div className="stat-cell">
            <div className="stat-value">6</div>
            <div className="stat-label">核心功能模块</div>
          </div>
        </div>
      </section>

      <section className="section" id="capabilities">
        <div className="section-head">
          <h2 className="section-title">从一只股票的数据，到一条策略的验证</h2>
          <p className="section-lead">
            平台围绕研究流程组织功能，每一块都指向同一个问题：这个判断，数据支持吗？
          </p>
        </div>
        <div className="feature-grid">
          {FEATURES.map((feature) => (
            <article className="feature-cell" key={feature.title}>
              <h3>{feature.title}</h3>
              <p>{feature.copy}</p>
              <div className="feature-spec">{feature.spec}</div>
            </article>
          ))}
        </div>
      </section>

      <section className="section" id="workflow" style={{ paddingTop: 0 }}>
        <div className="section-head">
          <h2 className="section-title">一条完整的研究链路</h2>
          <p className="section-lead">数据入库、筛选研究、回测验证、预测跟踪，四个环节首尾相接，结果可追溯。</p>
        </div>
        <div className="workflow">
          {WORKFLOW.map((step) => (
            <div className="workflow-step" key={step.index}>
              <div className="workflow-num">{step.index}</div>
              <h3>{step.title}</h3>
              <p>{step.copy}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="section" id="data" style={{ paddingTop: 0 }}>
        <div className="data-split">
          <div>
            <h2 className="section-title">数据留在本地，查询直接走列式引擎。</h2>
            <p className="section-lead">
              行情与因子以 Parquet 文件存放在本地数据目录，查询由 DuckDB 按列读取。
              数据始终掌握在自己手里，采集任务的每次运行都有记录，可随时核对覆盖范围与最新日期。
            </p>
          </div>
          <dl className="data-specs">
            {DATA_SPECS.map((spec) => (
              <div key={spec.key}>
                <dt>{spec.label}</dt>
                <dd>{spec.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      <section className="cta-band">
        <div className="cta-inner">
          <div>
            <h2>打开工作台，开始今天的研究。</h2>
            <p>使用管理员分配的账号登录，查看最新数据、任务与预测结果。</p>
          </div>
          <Link href="/login" className="btn btn-light">
            登录工作台
          </Link>
        </div>
      </section>

      <footer className="landing-footer">
        <div className="landing-footer-inner">
          <span>A 股数据平台 · 本地部署的量化研究终端</span>
          <span>数据仅供研究使用</span>
        </div>
      </footer>
    </main>
  );
}
