"use client";
import { useEffect, useState, useCallback } from "react";
import {
  Card,
  Table,
  Button,
  Select,
  Input,
  Space,
  Form,
  Tag,
  Progress,
  message,
} from "antd";
import type { TableProps } from "antd";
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

const STATUS_COLORS: Record<string, string> = {
  pending: "default",
  running: "processing",
  done: "success",
  failed: "error",
};

export function JobsPage() {
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [progressMap, setProgressMap] = useState<Record<number, ProgressInfo>>({});
  const [logModalJobId, setLogModalJobId] = useState<number | null>(null);
  const [triggerTask, setTriggerTask] = useState<string>("daily");
  const [scheduleForm] = Form.useForm();
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const r = await fetch("/api/jobs?limit=50");
      const d = await r.json();
      setJobs(d.jobs || []);
      // Refresh progress for running/pending jobs
      const running = (d.jobs || []).filter(
        (j: JobRecord) => j.status === "running" || j.status === "pending"
      );
      for (const j of running) {
        const pr = await fetch(`/api/jobs/${j.id}/progress`);
        if (pr.ok) {
          const p = await pr.json();
          setProgressMap(prev => ({ ...prev, [j.id]: p }));
        }
      }
    } catch (err) {
      console.error("refresh failed:", err);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const id = setInterval(refresh, 3000);
    return () => clearInterval(id);
  }, [refresh]);

  const onTrigger = async () => {
    setLoading(true);
    try {
      const r = await fetch("/api/jobs/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ taskName: triggerTask }),
      });
      if (!r.ok) {
        const e = await r.json();
        message.error(`触发失败: ${e.error}`);
      } else {
        message.success("已加入队列");
        await refresh();
      }
    } finally {
      setLoading(false);
    }
  };

  const onSchedule = async (values: { taskName: string; cron: string }) => {
    const r = await fetch("/api/jobs/schedule", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(values),
    });
    if (!r.ok) {
      const e = await r.json();
      message.error(`添加失败: ${e.error}`);
    } else {
      message.success("已添加定时任务");
      scheduleForm.resetFields();
      await refresh();
    }
  };

  const onCancelSchedule = async (id: number) => {
    const r = await fetch(`/api/jobs/schedule/${id}`, { method: "DELETE" });
    if (r.ok) {
      message.success("已删除");
      await refresh();
    } else {
      message.error("删除失败");
    }
  };

  const historyColumns: TableProps<JobRecord>["columns"] = [
    { title: "ID", dataIndex: "id", width: 60 },
    {
      title: "任务",
      dataIndex: "taskName",
      width: 110,
      render: (v: string) => TASK_OPTIONS.find(o => o.value === v)?.label ?? v,
    },
    {
      title: "状态",
      dataIndex: "status",
      width: 90,
      render: (v: string) => <Tag color={STATUS_COLORS[v]}>{v}</Tag>,
    },
    {
      title: "触发",
      dataIndex: "trigger",
      width: 90,
      render: (v: string) => (v === "manual" ? "手动" : "定时"),
    },
    {
      title: "进度",
      key: "progress",
      width: 200,
      render: (_: unknown, r: JobRecord) => {
        const p = progressMap[r.id];
        if (!p || p.total === 0) return r.status === "done" ? "完成" : "-";
        const percent = Math.min(100, Math.round((p.done / p.total) * 100));
        return <Progress percent={percent} size="small" format={() => `${p.done}/${p.total}`} />;
      },
    },
    {
      title: "开始",
      dataIndex: "startedAt",
      width: 170,
      render: (v: string | null) => (v ? new Date(v).toLocaleString() : "-"),
    },
    {
      title: "结束",
      dataIndex: "finishedAt",
      width: 170,
      render: (v: string | null) => (v ? new Date(v).toLocaleString() : "-"),
    },
    {
      title: "错误",
      dataIndex: "error",
      render: (v: string | null) => v ?? "-",
    },
    {
      title: "操作",
      key: "actions",
      width: 80,
      render: (_: unknown, r: JobRecord) => (
        <Button size="small" onClick={() => setLogModalJobId(r.id)}>日志</Button>
      ),
    },
  ];

  const scheduledColumns: TableProps<JobRecord>["columns"] = [
    { title: "ID", dataIndex: "id", width: 60 },
    {
      title: "任务",
      dataIndex: "taskName",
      width: 110,
      render: (v: string) => TASK_OPTIONS.find(o => o.value === v)?.label ?? v,
    },
    { title: "Cron", dataIndex: "cron", width: 150 },
    {
      title: "下次执行",
      dataIndex: "scheduledAt",
      width: 200,
      render: (v: string | null) => (v ? new Date(v).toLocaleString() : "-"),
    },
    {
      title: "操作",
      key: "actions",
      width: 80,
      render: (_: unknown, r: JobRecord) => (
        <Button size="small" danger onClick={() => onCancelSchedule(r.id)}>删除</Button>
      ),
    },
  ];

  const scheduledJobs = jobs.filter(j => j.trigger === "scheduled");
  const historyJobs = jobs.filter(j => j.trigger === "manual");

  return (
    <Space direction="vertical" style={{ width: "100%" }} size="large">
      <Card title="手动触发">
        <Space>
          <span>任务：</span>
          <Select
            value={triggerTask}
            onChange={setTriggerTask}
            options={TASK_OPTIONS}
            style={{ width: 150 }}
          />
          <Button type="primary" loading={loading} onClick={onTrigger}>
            立即执行
          </Button>
        </Space>
      </Card>

      <Card title="定时调度">
        <Form form={scheduleForm} layout="inline" onFinish={onSchedule}>
          <Form.Item name="taskName" rules={[{ required: true }]}>
            <Select placeholder="任务" options={TASK_OPTIONS} style={{ width: 150 }} />
          </Form.Item>
          <Form.Item name="cron" rules={[{ required: true }]}>
            <Input placeholder="0 2 * * *" style={{ width: 200 }} />
          </Form.Item>
          <Form.Item>
            <Button type="primary" htmlType="submit">添加</Button>
          </Form.Item>
        </Form>
        <Table<JobRecord>
          rowKey="id"
          style={{ marginTop: 16 }}
          dataSource={scheduledJobs}
          columns={scheduledColumns}
          pagination={false}
          size="small"
        />
      </Card>

      <Card title="任务历史">
        <Table<JobRecord>
          rowKey="id"
          dataSource={historyJobs}
          columns={historyColumns}
          pagination={{ pageSize: 20 }}
          size="small"
        />
      </Card>

      <LogModal
        jobId={logModalJobId}
        open={logModalJobId !== null}
        onClose={() => setLogModalJobId(null)}
      />
    </Space>
  );
}
