"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  App,
  Button,
  Card,
  Popconfirm,
  Progress,
  Space,
  Table,
  Tag,
  Typography,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import { PlayCircleOutlined, ReloadOutlined } from "@ant-design/icons";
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

function renderStepStatus(status: SeedStepResult["status"]) {
  if (status === "done") return <Tag color="success">完成</Tag>;
  if (status === "skipped") return <Tag>跳过</Tag>;
  return <Tag color="error">失败</Tag>;
}

function SummaryCell({
  label,
  value,
  sub,
}: {
  label: string;
  value: string;
  sub?: string;
}) {
  return (
    <div className="summary-cell">
      <div className="summary-label">{label}</div>
      <div className="summary-value">{value}</div>
      {sub ? <div className="summary-sub">{sub}</div> : null}
    </div>
  );
}

const stepMetaColumns: ColumnsType<SeedStepMeta> = [
  { title: "步骤", dataIndex: "title", width: 180 },
  {
    title: "说明",
    dataIndex: "description",
    render: (value: string) => (
      <Typography.Text style={{ fontSize: 13 }}>{value}</Typography.Text>
    ),
  },
  {
    title: "数据来源",
    dataIndex: "source",
    width: 280,
    render: (value: string) => (
      <Typography.Text code style={{ fontSize: 12 }}>
        {value}
      </Typography.Text>
    ),
  },
  {
    title: "预计数量",
    dataIndex: "expected",
    width: 100,
    render: (value: number | null) => (value === null ? "—" : formatCount(value)),
  },
  {
    title: "可用性",
    dataIndex: "available",
    width: 92,
    render: (value: boolean) =>
      value ? <Tag color="success">可用</Tag> : <Tag>无源</Tag>,
  },
];

const stepResultColumns: ColumnsType<SeedStepResult> = [
  { title: "步骤", dataIndex: "title", width: 180 },
  {
    title: "状态",
    dataIndex: "status",
    width: 84,
    render: (value: SeedStepResult["status"]) => renderStepStatus(value),
  },
  { title: "新增", dataIndex: "inserted", width: 76 },
  { title: "更新", dataIndex: "updated", width: 76 },
  { title: "跳过", dataIndex: "skipped", width: 76 },
  { title: "合计", dataIndex: "total", width: 76 },
  {
    title: "耗时",
    dataIndex: "durationMs",
    width: 96,
    render: (value: number) => formatDuration(value),
  },
  {
    title: "说明",
    dataIndex: "message",
    render: (value: string, record: SeedStepResult) =>
      record.error ? (
        <Typography.Text type="danger">{record.error}</Typography.Text>
      ) : (
        (value || "—")
      ),
  },
];

const tableColumns: ColumnsType<DbTableStatus> = [
  {
    title: "数据表",
    dataIndex: "label",
    width: 160,
    render: (value: string, record: DbTableStatus) => (
      <Space direction="vertical" size={0}>
        <span>{value}</span>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {record.name}
        </Typography.Text>
      </Space>
    ),
  },
  {
    title: "行数",
    dataIndex: "count",
    width: 110,
    render: (value: number) => formatCount(value),
  },
  {
    title: "可初始化",
    dataIndex: "seedable",
    width: 104,
    render: (value: boolean) =>
      value ? <Tag color="success">可初始化</Tag> : <Tag>不初始化</Tag>,
  },
  { title: "来源", dataIndex: "source" },
];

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
        const text = err instanceof Error ? err.message : String(err);
        setError(text);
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
  const availableSteps = status
    ? status.steps.filter((step) => step.available).length
    : 0;
  const totalStepCount = status?.steps.length ?? 0;
  const progress = status?.progress ?? null;
  const completedCount = progress?.completedSteps.length ?? 0;
  const progressPercent = Math.min(
    100,
    Math.round((completedCount / Math.max(1, totalStepCount)) * 100),
  );
  const currentStepTitle = useMemo(() => {
    if (!progress?.currentStepId || !status) return null;
    return (
      status.steps.find((step) => step.id === progress.currentStepId)?.title ??
      progress.currentStepId
    );
  }, [progress?.currentStepId, status]);

  const displayedRun = summary ?? status?.lastRun ?? null;
  const modelVersions = sources?.modelArtifactFiles ?? [];

  return (
    <div className="page-stack">
      <div className="page-head">
        <div>
          <h1 className="page-title">数据初始化</h1>
          <p className="page-subtitle">
            将平台业务数据与文件产物幂等写入 MySQL（stock_platform）；行情 parquet
            仍由 DuckDB 直接读取，不导入数据库。
          </p>
        </div>
        <div className="page-head-actions">
          <Button
            icon={<ReloadOutlined />}
            loading={loading}
            disabled={posting}
            onClick={() => void loadStatus(false)}
          >
            刷新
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
              开始初始化
            </Button>
          </Popconfirm>
        </div>
      </div>

      {error ? (
        <Alert
          type="error"
          showIcon
          message="操作失败"
          description={error}
          action={
            <Button size="small" loading={loading} onClick={() => void loadStatus(false)}>
              重试
            </Button>
          }
        />
      ) : null}

      <Alert
        type="info"
        showIcon
        message="初始化说明"
        description="所有步骤均为幂等写入：已存在的账号保留原密码，已存在的数据不会被覆盖；公告、监管事件、市场情绪、每日因子值来自 platform/prisma/seed-snapshots 快照，仅补齐缺失行。标记为“无源”的步骤因当前 data/ 目录下没有对应产物而跳过。"
      />

      {status && status.warnings.length > 0 ? (
        <Alert
          type="warning"
          showIcon
          message="数据源提示"
          description={
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {status.warnings.map((warning, index) => (
                <li key={`${index}-${warning}`}>{warning}</li>
              ))}
            </ul>
          }
        />
      ) : null}

      <div className="summary-grid">
        <SummaryCell
          label="数据表"
          value={tableSummary ? formatCount(tableSummary.total) : "—"}
          sub={tableSummary ? `非空 ${tableSummary.nonEmpty} 张` : undefined}
        />
        <SummaryCell
          label="数据库总行数"
          value={tableSummary ? formatCount(tableSummary.totalRows) : "—"}
          sub="stock_platform"
        />
        <SummaryCell
          label="可初始化步骤"
          value={status ? `${availableSteps} / ${totalStepCount}` : "—"}
          sub="按步骤顺序执行"
        />
        <SummaryCell
          label="种子快照"
          value={sources ? formatCount(sources.snapshotRows.total) : "—"}
          sub={
            sources
              ? `公告 ${formatCount(sources.snapshotRows.announcements)} · 监管 ${formatCount(sources.snapshotRows.regulatoryEvents)}`
              : undefined
          }
        />
        <SummaryCell
          label="日线 parquet"
          value={sources ? formatCount(sources.dailyParquetFiles) : "—"}
          sub={sources ? `股票名称 ${formatCount(sources.stockListCount)} 条` : undefined}
        />
        <SummaryCell
          label="因子定义"
          value={sources ? formatCount(sources.factorDefinitions) : "—"}
          sub="FactorCatalog"
        />
        <SummaryCell
          label="模型指标文件"
          value={sources ? formatCount(sources.modelArtifactFiles.length) : "—"}
          sub={modelVersions.length > 0 ? modelVersions.join(" · ") : "未发现"}
        />
        <SummaryCell
          label="回测策略结果"
          value={sources ? formatCount(sources.backtestStrategyRows) : "—"}
          sub={sources ? `${formatCount(sources.backtestRuns)} 个回测目录` : undefined}
        />
      </div>

      {isRunning ? (
        <Card title="初始化进行中">
          <Space direction="vertical" style={{ width: "100%" }} size="middle">
            <div>
              <Typography.Text strong>
                当前步骤：{currentStepTitle ?? "准备中…"}
              </Typography.Text>
            </div>
            <Progress percent={progressPercent} status="active" />
            <Table
              rowKey="id"
              size="small"
              pagination={false}
              loading={!progress}
              dataSource={progress?.completedSteps ?? []}
              columns={stepResultColumns}
              scroll={{ x: 920 }}
              locale={{ emptyText: "等待首个步骤完成…" }}
            />
          </Space>
        </Card>
      ) : null}

      <Card
        title="最近一次执行"
        extra={
          displayedRun ? (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {formatTime(displayedRun.startedAt)} · 耗时{" "}
              {formatDuration(displayedRun.durationMs)}
            </Typography.Text>
          ) : null
        }
      >
        <Table
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={displayedRun?.steps ?? []}
          columns={stepResultColumns}
          scroll={{ x: 920 }}
          locale={{ emptyText: "尚未执行初始化" }}
        />
      </Card>

      <Card title="初始化步骤">
        <Table
          rowKey="id"
          size="small"
          pagination={false}
          loading={loading && !status}
          dataSource={status?.steps ?? []}
          columns={stepMetaColumns}
          scroll={{ x: 980 }}
          locale={{ emptyText: error ? "加载失败，请重试" : "暂无步骤" }}
        />
      </Card>

      <Card title="数据库表状态">
        <Table
          rowKey="name"
          size="small"
          pagination={false}
          loading={loading && !status}
          dataSource={status?.tables ?? []}
          columns={tableColumns}
          scroll={{ x: 680 }}
          locale={{ emptyText: error ? "加载失败，请重试" : "暂无数据表" }}
        />
      </Card>
    </div>
  );
}
