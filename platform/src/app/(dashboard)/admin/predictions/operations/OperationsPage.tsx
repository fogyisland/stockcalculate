"use client";
import { useEffect, useState } from "react";
import {
  Alert,
  App,
  Button,
  Card,
  Input,
  Popconfirm,
  Space,
  Tag,
  Typography,
} from "antd";
import Link from "next/link";
import { apiErrorMessage, httpStatusFallback } from "@/lib/ui-errors";
import { formatDateTime } from "@/lib/datetime-format";

interface JobRow {
  id: number;
  taskName: string;
  status: string;
  trigger: string;
  params: { type?: string; pipelineCmd?: string } | null;
  /** Job enqueue (submit) time — CollectionJob.createdAt, ISO string. */
  createdAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
}

type Cmd = "retrain" | "backtest";

const LAST_JOB_KEY = "stock.predictions.operations.lastJobId";
const TERMINAL_STATUSES = new Set(["done", "failed"]);

const CMD_LABEL: Record<Cmd, string> = {
  retrain: "重训模型",
  backtest: "运行回测",
};

const CMD_DESC: Record<Cmd, string> = {
  retrain: "重新训练 LightGBM + LR 分类模型，写入 model_artifact 表。可耗时数分钟。",
  backtest: "在最近历史区间上运行超短线回测，写入 backtest_run 表。可耗时数分钟。",
};

const STATUS_LABEL: Record<string, string> = {
  done: "已完成",
  failed: "失败",
  running: "运行中",
  pending: "待执行",
};

const STATUS_COLOR: Record<string, string> = {
  done: "green",
  failed: "red",
  running: "orange",
  pending: "default",
};

/** YYYYMMDD or YYYY-MM-DD — the two shapes the pipeline accepts. */
const DATE_INPUT_RE = /^\d{4}-?\d{2}-?\d{2}$/;

export function OperationsPage() {
  const { message } = App.useApp();
  const [busy, setBusy] = useState<Cmd | null>(null);
  const [lastJob, setLastJob] = useState<JobRow | null>(null);
  const [restoring, setRestoring] = useState(true);
  const [pollDenied, setPollDenied] = useState(false);
  const [trainEnd, setTrainEnd] = useState("");
  const [trainStart, setTrainStart] = useState("");

  const lastJobId = lastJob?.id ?? null;
  const lastJobStatus = lastJob?.status ?? null;

  // 挂载时恢复最近一次任务，避免刷新页面后丢失进度。
  useEffect(() => {
    const raw = window.localStorage.getItem(LAST_JOB_KEY);
    const restoredId = raw ? Number(raw) : NaN;
    if (!Number.isInteger(restoredId) || restoredId <= 0) {
      setRestoring(false);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const r = await fetch(`/api/jobs/${restoredId}`, { cache: "no-store" });
        const d = (await r.json().catch(() => ({}))) as { job?: JobRow; error?: string };
        if (cancelled) return;
        if (r.status === 403 || r.status === 401) {
          setPollDenied(true);
          return;
        }
        if (r.ok && d.job) {
          setLastJob(d.job);
        } else if (r.status === 404) {
          window.localStorage.removeItem(LAST_JOB_KEY);
        }
      } catch (err) {
        console.warn("restore last prediction job failed:", err);
      } finally {
        if (!cancelled) setRestoring(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // 轮询未结束任务的实际进度，页面隐藏时暂停。
  useEffect(() => {
    if (lastJobId === null || lastJobStatus === null || TERMINAL_STATUSES.has(lastJobStatus)) {
      return;
    }
    let cancelled = false;
    const poll = async () => {
      try {
        const r = await fetch(`/api/jobs/${lastJobId}`, { cache: "no-store" });
        if (cancelled) return;
        if (r.status === 403 || r.status === 401) {
          setPollDenied(true);
          return;
        }
        if (!r.ok) return;
        const d = (await r.json()) as { job?: JobRow };
        if (!cancelled && d.job) setLastJob(d.job);
      } catch (err) {
        console.warn("poll prediction job failed:", err);
      }
    };
    const tick = () => {
      if (document.visibilityState === "visible") void poll();
    };
    const timer = window.setInterval(tick, 3000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [lastJobId, lastJobStatus]);

  // POST /api/admin/predictions/{cmd} returns 201 {job: CollectionJob}
  // (NOT {output}). See task-8-report.md §T8 corrections and the route
  // comment in platform/src/app/api/admin/predictions/retrain/route.ts.
  const trigger = async (cmd: Cmd, extra?: Record<string, unknown>) => {
    if (busy !== null) return;
    setBusy(cmd);
    try {
      const r = await fetch(`/api/admin/predictions/${cmd}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(extra ?? {}),
      });
      const d = (await r.json().catch(() => ({}))) as { job?: JobRow; error?: string };
      if (!r.ok) {
        message.error(`失败：${apiErrorMessage(d.error, httpStatusFallback(r.status))}`);
        return;
      }
      if (!d.job) {
        message.error("提交失败：服务端未返回任务信息");
        return;
      }
      setLastJob(d.job);
      setPollDenied(false);
      window.localStorage.setItem(LAST_JOB_KEY, String(d.job.id));
      message.success(`已加入队列 (#${d.job.id})`);
    } catch (e) {
      console.error("trigger prediction job failed:", e);
      message.error(`网络错误：${e instanceof Error ? e.message : "请稍后重试"}`);
    } finally {
      setBusy(null);
    }
  };

  const triggerRetrain = () => {
    const payload: Record<string, unknown> = {};
    const end = trainEnd.trim();
    const start = trainStart.trim();
    if (end && !DATE_INPUT_RE.test(end)) {
      message.error("训练结束日格式不正确，应为 YYYYMMDD 或 YYYY-MM-DD");
      return;
    }
    if (start && !DATE_INPUT_RE.test(start)) {
      message.error("训练开始日格式不正确，应为 YYYYMMDD 或 YYYY-MM-DD");
      return;
    }
    if (end) payload.trainEnd = end;
    if (start) payload.trainStart = start;
    void trigger("retrain", payload);
  };

  return (
    <Space direction="vertical" style={{ width: "100%" }} size="middle">
      <Typography.Title level={3} style={{ margin: 0 }}>
        预测管理 — 触发操作
      </Typography.Title>

      <Alert
        type="info"
        showIcon
        message="手动触发任务会立即进入 JobManager 队列。两者共享同一并发闸口（currentProc=1），请勿反复点击。"
      />

      <Card>
        <Space direction="vertical" style={{ width: "100%" }} size="middle">
          {(["retrain", "backtest"] as Cmd[]).map((cmd) => (
            <Card
              key={cmd}
              size="small"
              title={CMD_LABEL[cmd]}
              extra={
                <Popconfirm
                  title={`确认${CMD_LABEL[cmd]}?`}
                  description="任务可能耗时数分钟。"
                  onConfirm={() =>
                    cmd === "retrain" ? triggerRetrain() : void trigger(cmd)
                  }
                  okText="确认"
                  cancelText="取消"
                  disabled={busy !== null}
                  okButtonProps={{ loading: busy === cmd }}
                >
                  <Button
                    type="primary"
                    danger={cmd === "retrain"}
                    loading={busy === cmd}
                    disabled={busy !== null}
                  >
                    {busy === cmd ? "提交中..." : `立即${CMD_LABEL[cmd]}`}
                  </Button>
                </Popconfirm>
              }
            >
              <Typography.Paragraph style={{ margin: 0 }} type="secondary">
                {CMD_DESC[cmd]}
              </Typography.Paragraph>
              {cmd === "retrain" ? (
                <Space
                  wrap
                  size={8}
                  style={{ marginTop: 12, marginBottom: 8 }}
                  align="start"
                >
                  <Input
                    size="small"
                    style={{ width: 176 }}
                    placeholder="训练结束日 如 20261215"
                    value={trainEnd}
                    onChange={(event) => setTrainEnd(event.target.value)}
                    disabled={busy !== null}
                  />
                  <Input
                    size="small"
                    style={{ width: 176 }}
                    placeholder="训练开始日 可留空"
                    value={trainStart}
                    onChange={(event) => setTrainStart(event.target.value)}
                    disabled={busy !== null}
                  />
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    留空默认「今天 + 回溯 365 天」；滚动 60 日 z-score 需要约 60
                    个交易日的因子覆盖，窗口内无覆盖时重训会明确报错。
                  </Typography.Text>
                </Space>
              ) : null}
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                API: POST /api/admin/predictions/{cmd}
              </Typography.Text>
            </Card>
          ))}
        </Space>
      </Card>

      {restoring && !lastJob ? (
        <Card size="small" loading title="正在恢复最近任务…" />
      ) : null}

      {lastJob && (
        <Card size="small" title={`最近提交的任务 (#${lastJob.id})`}>
          <Space direction="vertical" style={{ width: "100%" }}>
            <Space wrap>
              <Tag color={STATUS_COLOR[lastJob.status] ?? "default"}>
                {STATUS_LABEL[lastJob.status] ?? lastJob.status}
              </Tag>
              <Tag>{lastJob.taskName}</Tag>
              {lastJob.params?.pipelineCmd && (
                <Tag color="blue">{lastJob.params.pipelineCmd}</Tag>
              )}
            </Space>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              于 {formatDateTime(lastJob.createdAt)} 提交
              {lastJob.startedAt &&
                ` · 开始 ${formatDateTime(lastJob.startedAt)}`}
              {lastJob.finishedAt &&
                ` · 结束 ${formatDateTime(lastJob.finishedAt)}`}
            </Typography.Text>
            {lastJob.error && (
              <Alert type="error" showIcon message={lastJob.error} />
            )}
            {pollDenied ? (
              <Alert
                type="warning"
                showIcon
                message="当前账号无任务查看权限，无法自动刷新进度"
              />
            ) : null}
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              在
              <Link href={`/jobs?jobId=${lastJob.id}`} target="_blank" rel="noopener">
                采集管理
              </Link>
              查看 stdout/stderr 与进度
            </Typography.Text>
          </Space>
        </Card>
      )}
    </Space>
  );
}
