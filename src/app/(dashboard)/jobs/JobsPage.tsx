"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  App,
  Button,
  Form,
  Input,
  Popconfirm,
  Progress,
  Select,
  Space,
  Table,
  Tooltip,
} from "antd";
import type { TableProps } from "antd";
import { ReloadOutlined } from "@ant-design/icons";
import { apiErrorMessage, httpStatusFallback } from "@/lib/ui-errors";
import { LogModal } from "./LogModal";

interface JobRecord {
  id: number;
  taskName: "stock_list" | "daily" | "minute" | "adjust_factors";
  status: "pending" | "running" | "done" | "failed";
  trigger: "manual" | "scheduled";
  cron: string | null;
  scheduledAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  total: number;
  done: number;
  failed: number;
  error: string | null;
  logTail: string;
  createdAt: string;
}

interface ProgressInfo {
  done: number;
  total: number;
  failed: number;
  sample: string[];
}

const TASK_OPTIONS = [
  { value: "stock_list", label: "股票列表" },
  { value: "daily", label: "日线" },
  { value: "minute", label: "分钟线" },
  { value: "adjust_factors", label: "复权因子" },
];

const TASK_LABELS: Record<string, string> = Object.fromEntries(
  TASK_OPTIONS.map((option) => [option.value, option.label])
);

const STATUS_META: Record<string, { label: string; className: string }> = {
  pending: { label: "排队中", className: "" },
  running: { label: "运行中", className: "status-run" },
  done: { label: "已完成", className: "status-ok" },
  failed: { label: "失败", className: "status-fail" },
};

const STATUS_FILTER_OPTIONS = [
  { value: "all", label: "全部状态" },
  { value: "pending", label: "排队中" },
  { value: "running", label: "运行中" },
  { value: "done", label: "已完成" },
  { value: "failed", label: "失败" },
];

const HISTORY_PAGE_SIZE = 10;

async function readJson<T>(response: Response): Promise<T> {
  try {
    return (await response.json()) as T;
  } catch (err) {
    console.error("jobs response JSON parse failed:", err);
    return {} as T;
  }
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function formatDateTime(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

function formatDuration(startedAt: string | null, finishedAt: string | null): string {
  if (!startedAt) return "—";
  const start = new Date(startedAt).getTime();
  const end = finishedAt ? new Date(finishedAt).getTime() : Date.now();
  if (Number.isNaN(start) || Number.isNaN(end)) return "—";
  const seconds = Math.max(0, Math.round((end - start) / 1000));
  if (seconds < 1) return "<1 秒";
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  const restSeconds = seconds % 60;
  if (minutes < 60) {
    return restSeconds > 0 ? `${minutes} 分 ${restSeconds} 秒` : `${minutes} 分`;
  }
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  return restMinutes > 0 ? `${hours} 小时 ${restMinutes} 分` : `${hours} 小时`;
}

function renderStatus(value: string) {
  const meta = STATUS_META[value] ?? { label: value, className: "" };
  return (
    <span className={`status-pill ${meta.className}`}>
      <i />
      {meta.label}
    </span>
  );
}

export function JobsPage() {
  const { message } = App.useApp();
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [progressMap, setProgressMap] = useState<Record<number, ProgressInfo>>({});
  const [pollIntervalMs, setPollIntervalMs] = useState(3000);
  const pollIntervalRef = useRef(3000);
  const [loading, setLoading] = useState(true);
  const [logModalJobId, setLogModalJobId] = useState<number | null>(null);
  const [triggerTask, setTriggerTask] = useState<string>("daily");
  const [scheduleForm] = Form.useForm();
  const [triggering, setTriggering] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [taskFilter, setTaskFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [historyPage, setHistoryPage] = useState(1);
  const [cancellingId, setCancellingId] = useState<number | null>(null);

  // Deep link from trigger forms: /jobs?jobId=123 opens that job's log modal.
  useEffect(() => {
    const raw = new URLSearchParams(window.location.search).get("jobId");
    const parsed = raw ? Number(raw) : NaN;
    if (Number.isInteger(parsed) && parsed > 0) {
      setLogModalJobId(parsed);
    }
  }, []);

  const refresh = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    try {
      const response = await fetch("/api/jobs?limit=100&includeProgress=1");
      if (!response.ok) throw new Error(httpStatusFallback(response.status, "刷新任务列表"));
      const data = await readJson<{ jobs?: JobRecord[]; progress?: Record<number, ProgressInfo> }>(response);
      const list = Array.isArray(data.jobs) ? data.jobs : [];
      setJobs(list);
      setLoadError(null);
      const nextInterval = list.some((job) => job.status === "running" || job.status === "pending")
        ? 2000
        : 10000;
      pollIntervalRef.current = nextInterval;
      setPollIntervalMs(nextInterval);
      setProgressMap(data.progress ?? {});
    } catch (err) {
      console.error("refresh jobs failed:", err);
      setLoadError(err instanceof Error ? `刷新任务列表失败：${err.message}` : "刷新任务列表失败");
    } finally {
      setLoading(false);
      if (manual) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let inFlight = false;
    const scheduleNext = () => {
      if (cancelled) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void run(), pollIntervalRef.current);
    };
    const run = async () => {
      if (cancelled) return;
      if (document.visibilityState !== "visible") {
        scheduleNext();
        return;
      }
      if (inFlight) return;
      inFlight = true;
      try {
        await refresh();
      } finally {
        inFlight = false;
      }
      scheduleNext();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") return;
      if (timer) clearTimeout(timer);
      void run();
    };
    void run();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [refresh]);

  const onTrigger = async () => {
    setTriggering(true);
    try {
      const response = await fetch("/api/jobs/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ taskName: triggerTask }),
      });
      const payload = await readJson<{ error?: string }>(response);
      if (!response.ok) throw new Error(apiErrorMessage(payload.error, httpStatusFallback(response.status, "触发任务")));
      message.success("已加入采集队列");
      await refresh();
    } catch (err) {
      console.error("trigger job failed:", err);
      message.error(err instanceof Error ? `触发失败：${err.message}` : "触发失败");
    } finally {
      setTriggering(false);
    }
  };

  const onSchedule = async (values: { taskName: string; cron: string }) => {
    setScheduling(true);
    try {
      const response = await fetch("/api/jobs/schedule", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      });
      const payload = await readJson<{ error?: string }>(response);
      if (!response.ok) throw new Error(apiErrorMessage(payload.error, httpStatusFallback(response.status, "添加定时任务")));
      message.success("已添加定时任务");
      scheduleForm.resetFields();
      await refresh();
    } catch (err) {
      console.error("add schedule failed:", err);
      message.error(err instanceof Error ? `添加失败：${err.message}` : "添加失败");
    } finally {
      setScheduling(false);
    }
  };

  const onCancelSchedule = async (id: number) => {
    if (cancellingId !== null) return;
    setCancellingId(id);
    try {
      const response = await fetch(`/api/jobs/schedule/${id}`, { method: "DELETE" });
      if (!response.ok) {
        const payload = await readJson<{ error?: string }>(response);
        throw new Error(apiErrorMessage(payload.error, httpStatusFallback(response.status, "取消定时任务")));
      }
      message.success("已取消定时任务");
      await refresh();
    } catch (err) {
      console.error("delete schedule failed:", err);
      message.error(err instanceof Error ? `删除失败：${err.message}` : "删除失败");
    } finally {
      setCancellingId(null);
    }
  };

  const renderProgress = (
    job: JobRecord,
    progress: ProgressInfo | undefined
  ) => {
    if (job.status === "pending") {
      return <span className="muted">等待执行</span>;
    }
    const source =
      progress && progress.total > 0
        ? progress
        : job.total > 0
          ? { done: job.done, total: job.total, failed: job.failed }
          : null;
    if (!source) {
      if (job.status === "done") return <span className="muted">已完成</span>;
      return <span className="muted">—</span>;
    }
    const percent = Math.min(100, Math.round((source.done / source.total) * 100));
    return (
      <div className="job-progress">
        <Progress
          percent={percent}
          size="small"
          showInfo={false}
          strokeColor={job.status === "failed" ? "#c7382c" : "#146b55"}
          trailColor="#edf1ec"
        />
        <span className="job-progress-text">
          {source.done.toLocaleString("zh-CN")} / {source.total.toLocaleString("zh-CN")}
          {source.failed > 0 ? ` · 失败 ${source.failed}` : ""}
        </span>
      </div>
    );
  };

  const historyColumns: TableProps<JobRecord>["columns"] = [
    {
      title: "任务",
      dataIndex: "taskName",
      width: 130,
      render: (value: string, row: JobRecord) => (
        <span className="job-task">
          {TASK_LABELS[value] ?? value}
          <span className="job-id">#{row.id}</span>
        </span>
      ),
    },
    {
      title: "状态",
      dataIndex: "status",
      width: 110,
      render: (value: string) => renderStatus(value),
    },
    {
      title: "触发方式",
      dataIndex: "trigger",
      width: 90,
      render: (value: string) => (value === "manual" ? "手动" : "定时"),
    },
    {
      title: "进度",
      key: "progress",
      width: 200,
      render: (_value: unknown, row: JobRecord) => renderProgress(row, progressMap[row.id]),
    },
    {
      title: "开始时间",
      dataIndex: "startedAt",
      width: 150,
      render: (value: string | null) => (
        <span className="mono-cell">{formatDateTime(value)}</span>
      ),
    },
    {
      title: "耗时",
      key: "duration",
      width: 110,
      render: (_value: unknown, row: JobRecord) => (
        <span className="mono-cell">{formatDuration(row.startedAt, row.finishedAt)}</span>
      ),
    },
    {
      title: "错误",
      dataIndex: "error",
      width: 170,
      render: (value: string | null) =>
        value ? (
          <Tooltip title={value}>
            <span className="job-error" tabIndex={0}>
              {value}
            </span>
          </Tooltip>
        ) : (
          <span className="muted">—</span>
        ),
    },
    {
      title: "操作",
      key: "actions",
      width: 84,
      fixed: "right",
      render: (_value: unknown, row: JobRecord) => (
        <Button size="small" onClick={() => setLogModalJobId(row.id)}>
          日志
        </Button>
      ),
    },
  ];

  const scheduledColumns: TableProps<JobRecord>["columns"] = [
    {
      title: "任务",
      dataIndex: "taskName",
      width: 140,
      render: (value: string, row: JobRecord) => (
        <span className="job-task">
          {TASK_LABELS[value] ?? value}
          <span className="job-id">#{row.id}</span>
        </span>
      ),
    },
    {
      title: "Cron",
      dataIndex: "cron",
      width: 140,
      render: (value: string | null) => <code className="cron-code">{value ?? "—"}</code>,
    },
    {
      title: "下次执行",
      dataIndex: "scheduledAt",
      width: 170,
      render: (value: string | null) => (
        <span className="mono-cell">{formatDateTime(value)}</span>
      ),
    },
    {
      title: "状态",
      dataIndex: "status",
      width: 110,
      render: (value: string) => renderStatus(value),
    },
    {
      title: "操作",
      key: "actions",
      width: 90,
      render: (_value: unknown, row: JobRecord) => (
        <Popconfirm
          title="取消该定时任务？"
          description="取消后将不再按计划自动执行。"
          okText="取消任务"
          cancelText="保留"
          okButtonProps={{ danger: true, loading: cancellingId === row.id }}
          onConfirm={() => void onCancelSchedule(row.id)}
          disabled={cancellingId !== null}
        >
          <Button size="small" danger loading={cancellingId === row.id}>
            删除
          </Button>
        </Popconfirm>
      ),
    },
  ];

  const scheduledJobs = useMemo(
    () =>
      jobs.filter(
        (job) => job.trigger === "scheduled" && job.status === "pending"
      ),
    [jobs]
  );
  const historyJobs = useMemo(
    () =>
      jobs.filter(
        (job) => job.trigger === "manual" || job.status !== "pending"
      ),
    [jobs]
  );
  const filteredHistory = useMemo(
    () =>
      historyJobs.filter(
        (job) =>
          (taskFilter === "all" || job.taskName === taskFilter) &&
          (statusFilter === "all" || job.status === statusFilter)
      ),
    [historyJobs, taskFilter, statusFilter]
  );

  const hasHistoryFilter = taskFilter !== "all" || statusFilter !== "all";

  useEffect(() => {
    const maxPage = Math.max(1, Math.ceil(filteredHistory.length / HISTORY_PAGE_SIZE));
    if (historyPage > maxPage) setHistoryPage(maxPage);
  }, [filteredHistory.length, historyPage]);

  return (
    <div className="page-stack">
      <div className="page-head">
        <div>
          <h1 className="page-title">采集管理</h1>
          <p className="page-subtitle">
            手动触发行情采集、配置定时调度，并跟踪任务进度与执行日志
          </p>
        </div>
        <div className="page-head-actions">
          <span className="live-hint">
            <span className="live-dot" />
            {pollIntervalMs === 2000 ? "运行中每 2 秒刷新" : "空闲时每 10 秒刷新"}
          </span>
          <Button
            icon={<ReloadOutlined />}
            loading={refreshing}
            onClick={() => void refresh(true)}
          >
            刷新
          </Button>
        </div>
      </div>

      {loadError ? (
        <Alert
          type="error"
          showIcon
          message="任务列表加载失败"
          description={loadError}
          action={
            <Button size="small" onClick={() => void refresh(true)}>
              重试
            </Button>
          }
        />
      ) : null}

      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title">手动触发</h2>
        </div>
        <Space wrap size="middle">
          <span className="field-label">采集任务</span>
          <Select
            value={triggerTask}
            onChange={setTriggerTask}
            options={TASK_OPTIONS}
            style={{ width: 180 }}
            aria-label="选择采集任务"
          />
          <Button
            type="primary"
            loading={triggering}
            onClick={() => void onTrigger()}
          >
            立即执行
          </Button>
        </Space>
        <p className="panel-hint">
          任务加入队列后按顺序执行；当前任务结束后会自动开始下一个排队任务，可在下方任务历史查看进度与日志。
        </p>
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title">定时调度</h2>
          <span className="panel-count">{scheduledJobs.length} 个计划</span>
        </div>
        <Form
          form={scheduleForm}
          layout="inline"
          onFinish={(values) => void onSchedule(values)}
          className="inline-form"
        >
          <Form.Item
            name="taskName"
            rules={[{ required: true, message: "请选择任务" }]}
          >
            <Select placeholder="选择任务" options={TASK_OPTIONS} style={{ width: 170 }} aria-label="定时任务类型" />
          </Form.Item>
          <Form.Item
            name="cron"
            rules={[{ required: true, message: "请输入 Cron 表达式" }]}
          >
            <Input placeholder="0 2 * * *" style={{ width: 190 }} aria-label="Cron 表达式" />
          </Form.Item>
          <Form.Item>
            <Button type="primary" htmlType="submit" loading={scheduling}>
              添加定时任务
            </Button>
          </Form.Item>
        </Form>
        <p className="panel-hint">
          Cron 为 5 段格式（分 时 日 月 周），例如 0 2 * * * 表示每天 02:00 执行。
        </p>
        <Table<JobRecord>
          rowKey="id"
          style={{ marginTop: 16 }}
          dataSource={scheduledJobs}
          columns={scheduledColumns}
          pagination={false}
          size="small"
          loading={loading}
          scroll={{ x: 640 }}
          locale={{ emptyText: loadError ? "加载失败，请重试" : "暂无定时任务" }}
        />
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title">
            任务历史
            <span className="panel-count">{filteredHistory.length}</span>
          </h2>
          <div className="filter-bar">
            <Select
              value={taskFilter}
              onChange={(value) => {
                setTaskFilter(value);
                setHistoryPage(1);
              }}
              options={[{ value: "all", label: "全部任务" }, ...TASK_OPTIONS]}
              style={{ width: 140 }}
              aria-label="按任务筛选"
            />
            <Select
              value={statusFilter}
              onChange={(value) => {
                setStatusFilter(value);
                setHistoryPage(1);
              }}
              options={STATUS_FILTER_OPTIONS}
              style={{ width: 130 }}
              aria-label="按状态筛选"
            />
          </div>
        </div>
        <Table<JobRecord>
          rowKey="id"
          dataSource={filteredHistory}
          loading={loading}
          columns={historyColumns}
          pagination={{
            current: historyPage,
            pageSize: HISTORY_PAGE_SIZE,
            total: filteredHistory.length,
            showSizeChanger: false,
            showTotal: (total) => `共 ${total} 条`,
            onChange: (page) => setHistoryPage(page),
          }}
          size="small"
          scroll={{ x: 1080 }}
          locale={{
            emptyText: loadError
              ? "加载失败，请重试"
              : hasHistoryFilter
                ? "没有符合筛选条件的任务"
                : "暂无采集任务",
          }}
        />
      </section>

      <LogModal
        jobId={logModalJobId}
        open={logModalJobId !== null}
        onClose={() => setLogModalJobId(null)}
      />
    </div>
  );
}
