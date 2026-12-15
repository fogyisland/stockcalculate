"use client";
import { useEffect, useState } from "react";
import {
  Button,
  Card,
  Popconfirm,
  Space,
  Table,
  Tag,
  Typography,
  message,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import { ScheduleFormModal } from "./ScheduleFormModal";
import { REPORT_TYPE_LABEL } from "@/lib/report-types";
import type { ReportType } from "@/types/reports";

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

export function SchedulesPage() {
  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState<JobRow | null>(null);
  const [creating, setCreating] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/reports?limit=100");
      const data = await res.json();
      setJobs(data.jobs ?? []);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  async function onDelete(id: number) {
    const res = await fetch(`/api/admin/reports/${id}`, { method: "DELETE" });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      message.error(err.error ?? "删除失败");
      return;
    }
    message.success("已删除");
    void load();
  }

  async function onRun(id: number) {
    const res = await fetch(`/api/admin/reports/${id}/run`, { method: "POST" });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      message.error(err.error ?? "触发失败");
      return;
    }
    message.success("已入队");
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
        <Tag color={s === "done" ? "green" : s === "failed" ? "red" : "default"}>
          {s === "done" ? "已完成" : s === "failed" ? "失败" : s === "running" ? "运行中" : "待执行"}
        </Tag>
      ),
    },
    {
      title: "产物大小",
      dataIndex: "artifactSize",
      render: (s) => (s ? `${(s / 1024).toFixed(1)} KB` : "—"),
    },
    {
      title: "操作",
      render: (_, row) => (
        <Space>
          <Button size="small" onClick={() => setEditing(row)}>编辑</Button>
          <Popconfirm title="立即跑一次?" onConfirm={() => onRun(row.id)}>
            <Button size="small">立即跑</Button>
          </Popconfirm>
          <Popconfirm title="删除该调度与产物?" onConfirm={() => onDelete(row.id)}>
            <Button size="small" danger>删除</Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <Card
      title={<Typography.Title level={4} style={{ margin: 0 }}>报告调度</Typography.Title>}
      extra={<Button type="primary" onClick={() => setCreating(true)}>新建调度</Button>}
    >
      <Table rowKey="id" dataSource={jobs} columns={columns} loading={loading} pagination={{ pageSize: 20 }} />

      {(creating || editing) && (
        <ScheduleFormModal
          editing={editing}
          onClose={() => { setCreating(false); setEditing(null); }}
          onSaved={() => { setCreating(false); setEditing(null); void load(); }}
        />
      )}
    </Card>
  );
}
