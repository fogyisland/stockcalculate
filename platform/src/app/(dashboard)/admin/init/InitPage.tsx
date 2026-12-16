"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { App, Button, Popconfirm } from "antd";
import {
  CloseCircleOutlined,
  InboxOutlined,
  InfoCircleOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import { apiErrorMessage, httpStatusFallback } from "@/lib/ui-errors";
import type {
  DbTableStatus,
  InitRunResponse,
  InitStatusResponse,
  SeedRunSummary,
  SeedStepMeta,
  SeedStepResult,
} from "@/lib/init-seed-types";

async function readJson<T>(res: Response): Promise<T | null> {
  try {
    return (await res.json()) as T;
  } catch (err) {
    console.warn("[admin/init] API returned non-JSON response:", err);
    return null;
  }
}

function readErrorText(payload: unknown, status: number, action: string): string {
  if (payload && typeof payload === "object" && "error" in payload) {
    const raw = (payload as { error?: unknown }).error;
    if (typeof raw === "string" && raw.trim()) {
      return apiErrorMessage(raw, httpStatusFallback(status, action));
    }
  }
  return httpStatusFallback(status, action);
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("zh-CN", { hour12: false });
}

function formatCount(value: number): string {
  return value.toLocaleString("zh-CN");
}

function StepBadge({
  step,
  result,
  isActive,
}: {
  step: SeedStepMeta;
  result: SeedStepResult | undefined;
  isActive: boolean;
}) {
  if (isActive) {
    return (
      <span className="init-badge run">
        <span className="init-spinner" />
        执行中
      </span>
    );
  }
  if (result?.status === "error") return <span className="init-badge err">失败</span>;
  if (result?.status === "skipped") return <span className="init-badge off">跳过</span>;
  if (result) return <span className="init-badge ok">完成</span>;
  if (!step.available) return <span className="init-badge off">无源</span>;
  return <span className="init-badge ok">可用</span>;
}

function stepRowClass(
  step: SeedStepMeta,
  result: SeedStepResult | undefined,
  isActive: boolean,
): string {
  if (result?.status === "error") return "init-step is-error";
  if (result) return "init-step is-done";
  if (isActive) return "init-step is-active";
  if (!step.available) return "init-step is-off";
  return "init-step";
}

export function InitPage() {
  const { message } = App.useApp();
  const [status, setStatus] = useState<InitStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [posting, setPosting] = useState(false);
  const [summary, setSummary] = useState<SeedRunSummary | null>(null);
  const mountedRef = useRef(true);

  const loadStatus = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetch("/api/admin/init", { cache: "no-store" });
      const payload = await readJson<InitStatusResponse>(res);
      if (!res.ok || !payload || !Array.isArray(payload.tables)) {
        throw new Error(readErrorText(payload, res.status, "加载初始化状态"));
      }
      if (!mountedRef.current) return;
      setStatus(payload);
      if (payload.lastRun) setSummary(payload.lastRun);
      setError(null);
    } catch (err) {
      if (!mountedRef.current) return;
      if (silent) {
        console.warn("[admin/init] status poll failed:", err);
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current && !silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void loadStatus(false);
    return () => {
      mountedRef.current = false;
    };
  }, [loadStatus]);

  const serverRunning = Boolean(status?.progress.running);
  const isRunning = posting || serverRunning;

  useEffect(() => {
    if (!isRunning) return;
    const timer = window.setInterval(() => {
      void loadStatus(true);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [isRunning, loadStatus]);

  const handleRun = useCallback(async () => {
    if (posting) return;
    setPosting(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/init", { method: "POST" });
      const payload = await readJson<InitRunResponse>(res);
      if (!res.ok || !payload?.summary) {
        throw new Error(readErrorText(payload, res.status, "数据库初始化"));
      }
      if (!mountedRef.current) return;
      setSummary(payload.summary);
      const failed = payload.summary.steps.filter(
        (step) => step.status === "error",
      ).length;
      if (failed > 0) {
        message.warning(`初始化结束，其中 ${failed} 个步骤失败，请查看执行结果`);
      } else {
        message.success("数据库初始化完成");
      }
    } catch (err) {
      if (!mountedRef.current) return;
      const text = err instanceof Error ? err.message : String(err);
      setError(text);
      message.error(text);
    } finally {
      if (mountedRef.current) {
        setPosting(false);
        void loadStatus(true);
      }
    }
  }, [loadStatus, message, posting]);

  const sources = status?.sources ?? null;
  const tableSummary = status?.tableSummary ?? null;
  const steps = useMemo(() => status?.steps ?? [], [status?.steps]);
  const availableSteps = steps.filter((step) => step.available).length;
  const progress = status?.progress ?? null;
  const completedCount = progress?.completedSteps.length ?? 0;
  const progressPercent = Math.min(
    100,
    Math.round((completedCount / Math.max(1, steps.length)) * 100),
  );

  const resultById = useMemo(() => {
    const map = new Map<string, SeedStepResult>();
    for (const step of progress?.completedSteps ?? []) map.set(step.id, step);
    return map;
  }, [progress?.completedSteps]);

  const displayedRun = summary ?? status?.lastRun ?? null;
  const runResults = displayedRun?.steps ?? [];
  const currentStepTitle = useMemo(() => {
    if (!progress?.currentStepId) return null;
    return (
      steps.find((step) => step.id === progress.currentStepId)?.title ??
      progress.currentStepId
    );
  }, [progress?.currentStepId, steps]);

  const heroStats = [
    {
      label: "数据表",
      value: tableSummary ? formatCount(tableSummary.total) : "—",
    },
    { label: "可初始化步骤", value: `${availableSteps} / ${steps.length || 7}` },
    {
      label: "数据库总行数",
      value: tableSummary ? formatCount(tableSummary.totalRows) : "—",
    },
    {
      label: "种子快照",
      value: sources ? formatCount(sources.snapshotRows.total) : "—",
    },
  ];

  const kpis = [
    {
      label: "日线 parquet",
      value: sources ? formatCount(sources.dailyParquetFiles) : "—",
      hint: sources ? `股票名称 ${formatCount(sources.stockListCount)} 条` : "股票池数据源",
      tone: "",
    },
    {
      label: "因子定义",
      value: sources ? formatCount(sources.factorDefinitions) : "—",
      hint: "FactorCatalog 目录",
      tone: "",
    },
    {
      label: "模型指标文件",
      value: sources ? formatCount(sources.modelArtifactFiles.length) : "—",
      hint:
        sources && sources.modelArtifactFiles.length > 0
          ? sources.modelArtifactFiles.join(" · ")
          : "未发现模型产物",
      tone: "tone-gold",
    },
    {
      label: "回测策略结果",
      value: sources ? formatCount(sources.backtestStrategyRows) : "—",
      hint: sources ? `${formatCount(sources.backtestRuns)} 个回测目录` : "回测产物",
      tone: "",
    },
  ];

  return (
    <div className="page-stack">
      <section className="init-hero">
        <span className="init-hero-eyebrow">管理配置 · Data Initialization</span>
        <h1 className="init-hero-title">数据初始化</h1>
        <p className="init-hero-lead">
          把平台业务数据与文件产物幂等写入 MySQL（stock_platform）。行情 parquet
          仍由 DuckDB 直接读取，不导入数据库；重复执行不会覆盖已有账号密码与业务数据。
        </p>
        <div className="init-hero-actions">
          <Button
            icon={<ReloadOutlined />}
            loading={loading}
            disabled={posting}
            onClick={() => void loadStatus(false)}
          >
            刷新状态
          </Button>
          <Popconfirm
            title="确认执行数据库初始化？"
            description="将按步骤补齐缺失数据（已有账号密码与业务数据不会被覆盖），通常耗时约 20–40 秒。"
            okText="开始初始化"
            cancelText="取消"
            onConfirm={() => void handleRun()}
            disabled={isRunning}
          >
            <Button
              type="primary"
              icon={<PlayCircleOutlined />}
              loading={posting}
              disabled={serverRunning}
            >
              {serverRunning ? "初始化进行中" : "开始初始化"}
            </Button>
          </Popconfirm>
        </div>
        <div className="init-hero-stat">
          {heroStats.map((stat) => (
            <div className="init-hero-stat-item" key={stat.label}>
              <span className="init-hero-stat-value">{stat.value}</span>
              <span className="init-hero-stat-label">{stat.label}</span>
            </div>
          ))}
        </div>
      </section>

      {error ? (
        <div className="init-note error" role="alert">
          <CloseCircleOutlined className="init-note-icon" />
          <div>
            <div className="init-note-title">操作失败</div>
            <div>{error}</div>
          </div>
        </div>
      ) : null}

      <div className="init-note info">
        <InfoCircleOutlined className="init-note-icon" />
        <div>
          <div className="init-note-title">初始化说明</div>
          所有步骤均为幂等写入：已存在的账号保留原密码，已存在的数据不会被覆盖；
          公告、监管事件、市场情绪、每日因子值来自
          <code>platform/prisma/seed-snapshots</code>
          快照，仅补齐缺失行；标记为「无源」的步骤因当前 data/ 目录下没有对应产物而跳过。
        </div>
      </div>

      {status && status.warnings.length > 0 ? (
        <div className="init-note warn">
          <WarningOutlined className="init-note-icon" />
          <div>
            <div className="init-note-title">数据源提示</div>
            <ul>
              {status.warnings.map((warning, index) => (
                <li key={`${index}-${warning}`}>{warning}</li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}

      <div className="init-kpis">
        {kpis.map((kpi) => (
          <div className={`init-kpi${kpi.tone ? ` ${kpi.tone}` : ""}`} key={kpi.label}>
            <div className="init-kpi-label">{kpi.label}</div>
            <div className="init-kpi-value">{kpi.value}</div>
            <div className="init-kpi-hint">{kpi.hint}</div>
          </div>
        ))}
      </div>

      <div className="init-split">
        <section className="panel">
          <div className="panel-head">
            <h2 className="panel-title">
              初始化步骤
              <span className="panel-count">
                {availableSteps} / {steps.length || 7} 可用
              </span>
            </h2>
            <span className="date-chip">按顺序执行</span>
          </div>
          {steps.length === 0 ? (
            <div className="empty-state">
              <InboxOutlined className="empty-icon" />
              <div className="empty-title">{loading ? "正在载入步骤…" : "暂无步骤"}</div>
              <div className="empty-desc">
                {error
                  ? "加载失败，请点击右上角「刷新状态」重试。"
                  : "接口返回的步骤列表为空。"}
              </div>
            </div>
          ) : (
            <ol className="init-steps">
              {steps.map((step, index) => {
                const result = resultById.get(step.id);
                const isActive = progress?.currentStepId === step.id;
                return (
                  <li className={stepRowClass(step, result, isActive)} key={step.id}>
                    <span className="init-step-index">{index + 1}</span>
                    <div>
                      <div className="init-step-title">{step.title}</div>
                      <p className="init-step-desc">{step.description}</p>
                      <span className="init-step-source">{step.source}</span>
                    </div>
                    <div className="init-step-meta">
                      <span className="init-step-count">
                        <small>预计</small>
                        {step.expected === null ? "—" : formatCount(step.expected)}
                      </span>
                      <StepBadge step={step} result={result} isActive={isActive} />
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </section>

        <div className="init-side">
          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">最近一次执行</h2>
              {displayedRun ? (
                <span className="date-chip">
                  {formatTime(displayedRun.startedAt)} ·{" "}
                  {formatDuration(displayedRun.durationMs)}
                </span>
              ) : null}
            </div>

            {isRunning ? (
              <>
                <div className="init-progress">
                  <div
                    className="init-progress-bar"
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>
                <div className="init-run-msg" style={{ marginBottom: 10 }}>
                  当前步骤：{currentStepTitle ?? "准备中…"}
                </div>
              </>
            ) : null}

            {runResults.length === 0 ? (
              <div className="empty-state">
                <InboxOutlined className="empty-icon" />
                <div className="empty-title">尚未执行初始化</div>
                <div className="empty-desc">
                  点击右上角「开始初始化」，系统会按步骤把缺失数据补齐到 MySQL。
                </div>
              </div>
            ) : (
              <div className="init-run-list">
                {runResults.map((step) => (
                  <div className="init-run-row" key={step.id}>
                    <span
                      className={`init-run-dot${
                        step.status === "error"
                          ? " err"
                          : step.status === "skipped"
                            ? " skip"
                            : ""
                      }`}
                    />
                    <div>
                      <div className="init-run-title">{step.title}</div>
                      <div className={`init-run-msg${step.error ? " err" : ""}`}>
                        {step.error ?? step.message ?? "—"}
                      </div>
                    </div>
                    <div className="init-run-metrics">
                      <span className={`init-metric${step.inserted === 0 ? " muted" : ""}`}>
                        +{step.inserted}
                      </span>
                      <span className={`init-metric${step.updated === 0 ? " muted" : ""}`}>
                        ~{step.updated}
                      </span>
                      <span className="init-metric muted">-{step.skipped}</span>
                      <span className="init-metric muted">
                        {formatDuration(step.durationMs)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">操作指引</h2>
            </div>
            <ul className="init-guide">
              <li>
                <span className="init-guide-step">1</span>
                <span>
                  <b>确认</b>：点击右上角「开始初始化」，系统按左侧 7 个步骤顺序执行。
                </span>
              </li>
              <li>
                <span className="init-guide-step">2</span>
                <span>
                  <b>补齐</b>：只写入缺失记录；已有账号密码与业务数据保持不变。
                </span>
              </li>
              <li>
                <span className="init-guide-step">3</span>
                <span>
                  <b>复核</b>：执行完成后在上方查看每步的新增 / 更新 / 跳过与耗时。
                </span>
              </li>
            </ul>
            <div className="init-guide-note">
              首次执行约 30 秒（股票池扫描日线 parquet 约 20–25 秒）；重复执行为幂等操作，不会重复写入。
            </div>
          </section>
        </div>
      </div>

      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title">
            数据库表状态
            <span className="panel-count">
              {tableSummary ? `${formatCount(tableSummary.totalRows)} 行` : ""}
            </span>
          </h2>
          <span className="date-chip">
            {tableSummary ? `非空 ${tableSummary.nonEmpty} / ${tableSummary.total} 张` : "—"}
          </span>
        </div>
        {status ? (
          <div className="init-table-grid">
            {status.tables.map((table: DbTableStatus) => (
              <div
                className={`init-table-tile${table.seedable ? " is-seedable" : ""}`}
                key={table.name}
              >
                <div className="init-table-name">{table.name}</div>
                <div className="init-table-label">{table.label}</div>
                <div className={`init-table-count${table.count === 0 ? " zero" : ""}`}>
                  {formatCount(table.count)}
                </div>
                <div className="init-table-source">{table.source}</div>
              </div>
            ))}
          </div>
        ) : (
          <div className="empty-state">
            <InboxOutlined className="empty-icon" />
            <div className="empty-title">{loading ? "正在载入表状态…" : "暂无数据表"}</div>
            <div className="empty-desc">
              {error ? "加载失败，请点击右上角「刷新状态」重试。" : "接口未返回数据表。"}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
