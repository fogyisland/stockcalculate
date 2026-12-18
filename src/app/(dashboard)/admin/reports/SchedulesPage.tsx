"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  App,
  Button,
  Card,
  Popconfirm,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import { ScheduleFormModal } from "./ScheduleFormModal";
import { REPORT_TYPE_LABEL } from "@/lib/report-types";
import type { ReportType } from "@/types/reports";
import { apiErrorMessage, httpStatusFallback } from "@/lib/ui-errors";

interface ScheduleParams {
  codes?: string[];
  query?: Record<string, unknown>;
  ownerUserId?: string;
  date?: string;
}

interface JobRow {
  id: number;
  type: ReportType;
  status: string;
  cron: string | null;
  artifactSize: number | null;
  artifactMime: string | null;
  error: string | null;
  scheduledAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  params: ScheduleParams;
}

interface ListResponse {
  jobs?: JobRow[];
  error?: string;
}

async function readJson<T>(res: Response): Promise<T> {
  try {
    return (await res.json()) as T;
  } catch (err) {
    console.warn("report schedule API returned non-JSON response:", err);
    return {} as T;
  }
}

function formatTime(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("zh-CN", { hour12: false });
}

export function SchedulesPage() {
  const { message } = App.useApp();
  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<JobRow | null>(null);
  const [creating, setCreating] = useState(false);
  const [pendingAction, setPendingAction] = useState<{ id: number; kind: "delete" | "run" } | null>(
    null,
  );
  const loadSeqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    try {
      const res = await fetch("/api/admin/reports?limit=100", { cache: "no-store" });
      const data = await readJson<ListResponse>(res);
      if (seq !== loadSeqRef.current) return;
      if (!res.ok) {
        throw new Error(apiErrorMessage(data.error, httpStatusFallback(res.status, "加载调度列表")));
      }
      setJobs(Array.isArray(data.jobs) ? data.jobs : []);
      setLoadError(null);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      console.error("load report schedules failed:", err);
      setLoadError(err instanceof Error ? err.message : "加载调度列表失败");
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      loadSeqRef.current += 1;
    };
  }, [load]);

  async function onDelete(id: number) {
    if (pendingAction) return;
    setPendingAction({ id, kind: "delete" });
    try {
      const res = await fetch(`/api/admin/reports/${id}`, { method: "DELETE" });
      const payload = await readJson<{ error?: string }>(res);
      if (!res.ok) {
        message.error(apiErrorMessage(payload.error, "删除失败"));
        return;
      }
      message.success("已删除");
      await load();
    } catch (err) {
      console.error("delete report schedule failed:", err);
      message.error("删除失败，请检查网络后重试");
    } finally {
      setPendingAction(null);
    }
  }

  async function onRun(id: number) {
    if (pendingAction) return;
    setPendingAction({ id, kind: "run" });
    try {
      const res = await fetch(`/api/admin/reports/${id}/run`, { method: "POST" });
      const payload = await readJson<{ error?: string }>(res);
      if (!res.ok) {
        message.error(apiErrorMessage(payload.error, "触发失败"));
        return;
      }
      message.success("已入队");
      await load();
    } catch (err) {
      console.error("run report schedule failed:", err);
      message.error("触发失败，请检查网络后重试");
    } finally {
      setPendingAction(null);
    }
  }

  const columns: ColumnsType<JobRow> = [
    { title: "ID", dataIndex: "id", width: 60 },
    {
      title: "类型",
      dataIndex: "type",
      render: (t: ReportType) => <Tag color="blue">{REPORT_TYPE_LABEL[t] ?? t}</Tag>,
    },
    { title: "Cron", dataIndex: "cron", render: (c) => c ?? "—" },
    {
      title: "状态",
      dataIndex: "status",
      render: (s) => (
        <Tag color={s === "done" ? "green" : s === "failed" ? "red" : s === "running" ? "blue" : "default"}>
          {s === "done" ? "已完成" : s === "failed" ? "失败" : s === "running" ? "运行中" : "待执行"}
        </Tag>
      ),
    },
    {
      title: "产物大小",
      dataIndex: "artifactSize",
      width: 100,
      render: (s) => (s ? `${(s / 1024).toFixed(1)} KB` : "—"),
    },
    {
      title: "计划/完成时间",
      width: 180,
      render: (_, row) => (
        <span className="muted">
          {row.scheduledAt ? formatTime(row.scheduledAt) : "—"}
          {row.finishedAt ? ` → ${formatTime(row.finishedAt)}` : ""}
        </span>
      ),
    },
    {
      title: "错误",
      dataIndex: "error",
      width: 200,
      ellipsis: true,
      render: (value: string | null) =>
        value ? (
          <Tooltip title={value}>
            <span tabIndex={0}>{value.length > 60 ? `${value.slice(0, 60)}…` : value}</span>
          </Tooltip>
        ) : (
          "—"
        ),
    },
    {
      title: "操作",
      width: 240,
      render: (_, row) => {
        const isDeleting = pendingAction?.id === row.id && pendingAction.kind === "delete";
        const isRunning = pendingAction?.id === row.id && pendingAction.kind === "run";
        const busy = pendingAction !== null;
        return (
          <Space>
            <Button size="small" disabled={busy} onClick={() => setEditing(row)}>
              编辑
            </Button>
            <Popconfirm
              title="立即跑一次?"
              onConfirm={() => void onRun(row.id)}
              disabled={busy}
              okButtonProps={{ loading: isRunning }}
              okText="运行"
              cancelText="取消"
            >
              <Button size="small" loading={isRunning} disabled={busy && !isRunning}>
                立即跑
              </Button>
            </Popconfirm>
            <Popconfirm
              title="删除该调度与产物?"
              onConfirm={() => void onDelete(row.id)}
              disabled={busy}
              okButtonProps={{ danger: true, loading: isDeleting }}
              okText="删除"
              cancelText="取消"
            >
              <Button size="small" danger loading={isDeleting} disabled={busy && !isDeleting}>
                删除
              </Button>
            </Popconfirm>
          </Space>
        );
      },
    },
  ];

  return (
    <Card
      title={<Typography.Title level={4} style={{ margin: 0 }}>报告调度</Typography.Title>}
      extra={
        <Space wrap>
          <Button loading={loading} onClick={() => void load()}>
            刷新
          </Button>
          <Button type="primary" onClick={() => setCreating(true)}>
            新建调度
          </Button>
        </Space>
      }
    >
      {loadError ? (
        <Alert
          type="error"
          showIcon
          message="调度列表加载失败"
          description={loadError}
          style={{ marginBottom: 16 }}
          action={
            <Button size="small" loading={loading} onClick={() => void load()}>
              重试
            </Button>
          }
        />
      ) : null}
      <Table
        rowKey="id"
        dataSource={jobs}
        columns={columns}
        loading={loading}
        pagination={{ pageSize: 20, showSizeChanger: false }}
        scroll={{ x: 1080 }}
        locale={{ emptyText: loadError ? "加载失败，请重试" : "暂无调度" }}
      />

      {(creating || editing) && (
        <ScheduleFormModal
          editing={editing}
          onClose={() => {
            setCreating(false);
            setEditing(null);
          }}
          onSaved={() => {
            setCreating(false);
            setEditing(null);
            void load();
          }}
        />
      )}
    </Card>
  );
}
