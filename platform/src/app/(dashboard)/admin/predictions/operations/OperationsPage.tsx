"use client";
import { useState } from "react";
import {
  Alert,
  Button,
  Card,
  Popconfirm,
  Space,
  Tag,
  Typography,
  message,
} from "antd";

interface JobRow {
  id: number;
  taskName: string;
  status: string;
  trigger: string;
  params: { type?: string; pipelineCmd?: string } | null;
  queuedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
}

type Cmd = "retrain" | "backtest";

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

export function OperationsPage() {
  const [busy, setBusy] = useState<Cmd | null>(null);
  const [lastJob, setLastJob] = useState<JobRow | null>(null);

  // POST /api/admin/predictions/{cmd} returns 201 {job: CollectionJob}
  // (NOT {output}). See task-8-report.md §T8 corrections and the route
  // comment in platform/src/app/api/admin/predictions/retrain/route.ts.
  const trigger = async (cmd: Cmd) => {
    setBusy(cmd);
    try {
      const r = await fetch(`/api/admin/predictions/${cmd}`, { method: "POST" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        const errMsg = (d as { error?: string }).error ?? r.statusText;
        message.error(`失败: ${errMsg}`);
        return;
      }
      const job = (d as { job: JobRow }).job;
      setLastJob(job);
      message.success(`已加入队列 (#${job.id})`);
    } catch (e) {
      message.error(`网络错误: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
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
                  onConfirm={() => trigger(cmd)}
                  okText="确认"
                  cancelText="取消"
                  disabled={busy !== null}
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
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                API: POST /api/admin/predictions/{cmd}
              </Typography.Text>
            </Card>
          ))}
        </Space>
      </Card>

      {lastJob && (
        <Card
          size="small"
          title={`最近提交的任务 (#${lastJob.id})`}
        >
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
              于 {new Date(lastJob.queuedAt).toLocaleString("zh-CN")} 提交
              {lastJob.startedAt &&
                ` · 开始 ${new Date(lastJob.startedAt).toLocaleString("zh-CN")}`}
              {lastJob.finishedAt &&
                ` · 结束 ${new Date(lastJob.finishedAt).toLocaleString("zh-CN")}`}
            </Typography.Text>
            {lastJob.error && (
              <Alert type="error" showIcon message={lastJob.error} />
            )}
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              在
              <a href="/jobs" target="_blank" rel="noopener">采集管理</a>
              查看 stdout/stderr 与进度
            </Typography.Text>
          </Space>
        </Card>
      )}
    </Space>
  );
}
