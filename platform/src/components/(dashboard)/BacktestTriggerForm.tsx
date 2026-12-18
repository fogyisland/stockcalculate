"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, App, Form, DatePicker, Select, Button } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import { apiErrorMessage, httpStatusFallback } from "@/lib/ui-errors";

const STRATEGIES = [
  { label: "强势 Top 5", value: "topN_5_strong" },
  { label: "强势 Top 20", value: "topN_20_strong" },
  { label: "强势 Top 50", value: "topN_50_strong" },
  { label: "阈值强势精选", value: "threshold_strong" },
  { label: "多空对冲 Top 10", value: "long_short_top10" },
];

const JOB_STATUS_LABELS: Record<string, string> = {
  pending: "排队中",
  running: "运行中",
  done: "已完成",
  failed: "失败",
};

const DEFAULT_MODEL_VERSIONS = [
  { label: "Active (推荐)", value: "active" },
];

export default function BacktestTriggerForm({
  defaultStartDate,
  defaultEndDate,
}: {
  defaultStartDate?: string;
  defaultEndDate?: string;
}) {
  const router = useRouter();
  const { message } = App.useApp();
  const [busy, setBusy] = useState(false);
  const [startDate, setStartDate] = useState<Dayjs | null>(
    defaultStartDate ? dayjs(defaultStartDate) : null,
  );
  const [endDate, setEndDate] = useState<Dayjs | null>(
    defaultEndDate ? dayjs(defaultEndDate) : null,
  );
  const [strategy, setStrategy] = useState<string>("topN_20_strong");
  const [modelVersion, setModelVersion] = useState<string>("active");
  const [modelOptions, setModelOptions] = useState(DEFAULT_MODEL_VERSIONS);
  const [activeJob, setActiveJob] = useState<{
    id: number;
    status: string;
    errorMessage?: string | null;
  } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch("/api/backtest/models", { signal: controller.signal });
        if (!res.ok) {
          message.warning("模型版本列表加载失败，已使用默认 Active 模型");
          return;
        }
        const data = (await res.json()) as {
          models?: Array<{ version: string; trainDate: string; isActive: number }>;
        };
        if (controller.signal.aborted || !Array.isArray(data.models)) return;
        const opts = [
          ...DEFAULT_MODEL_VERSIONS,
          ...data.models.map((m) => ({
            label: m.isActive ? `${m.version} (推荐 · ${m.trainDate})` : `${m.version} (${m.trainDate})`,
            value: m.version,
          })),
        ];
        setModelOptions(opts);
      } catch {
        // ignore abort / transient error
      }
    })();
    return () => {
      controller.abort();
    };
  }, [message]);

  const activeJobId = activeJob?.id;
  const activeJobStatus = activeJob?.status;

  useEffect(() => {
    if (!activeJobId) return;
    if (activeJobStatus === "done" || activeJobStatus === "failed") return;
    let cancelled = false;
    const timer = setInterval(async () => {
      try {
        const res = await fetch(`/api/backtest/jobs/${activeJobId}`);
        if (!res.ok) return;
        const data = (await res.json()) as {
          job?: { id: number; status: string; errorMessage?: string | null };
        };
        if (cancelled || !data.job) return;
        setActiveJob(data.job);
        if (data.job.status === "done") {
          message.success(`回测任务 #${data.job.id} 已完成`);
          router.refresh();
        } else if (data.job.status === "failed") {
          message.error(`回测任务 #${data.job.id} 失败：${data.job.errorMessage ?? "未知错误"}`);
        }
      } catch {
        // ignore transient poll error
      }
    }, 2000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [activeJobId, activeJobStatus, message, router]);

  async function onSubmit() {
    if (busy) return;
    if (!startDate || !endDate) {
      message.warning("请选择起始和结束日期");
      return;
    }
    setBusy(true);
    try {
      const r = await fetch("/api/admin/predictions/backtest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          startDate: startDate.format("YYYY-MM-DD"),
          endDate: endDate.format("YYYY-MM-DD"),
          strategy,
          modelVersion,
        }),
      });
      const body = (await r.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
        job?: { id?: number; status?: string };
      };
      if (r.status !== 201 || !body.job?.id) {
        const raw = body.error ?? body.message;
        message.error(
          `提交失败：${apiErrorMessage(raw, httpStatusFallback(r.status, "提交回测"))}`,
        );
        return;
      }
      message.success(`回测任务已提交 #${body.job.id}`);
      setActiveJob({ id: body.job.id, status: body.job.status ?? "pending" });
    } catch (e) {
      console.error("submit backtest failed:", e);
      message.error(`提交失败：${e instanceof Error ? e.message : "网络错误"}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Form layout="vertical" onFinish={onSubmit}>
      <Form.Item label="起始日期" required>
        <DatePicker
          value={startDate}
          onChange={setStartDate}
          disabled={busy}
          style={{ width: "100%" }}
          format="YYYY-MM-DD"
          aria-label="起始日期"
        />
      </Form.Item>
      <Form.Item label="结束日期" required>
        <DatePicker
          value={endDate}
          onChange={setEndDate}
          disabled={busy}
          style={{ width: "100%" }}
          format="YYYY-MM-DD"
          aria-label="结束日期"
        />
      </Form.Item>
      <Form.Item label="策略" required>
        <Select
          value={strategy}
          onChange={setStrategy}
          disabled={busy}
          options={STRATEGIES}
          aria-label="回测策略"
        />
      </Form.Item>
      <Form.Item label="模型版本" required>
        <Select
          value={modelVersion}
          onChange={setModelVersion}
          disabled={busy}
          options={modelOptions}
          aria-label="模型版本"
        />
      </Form.Item>
      <Form.Item>
        <Button type="primary" htmlType="submit" loading={busy} disabled={busy}>
          提交回测
        </Button>
      </Form.Item>
      {activeJob && (
        <Alert
          type={
            activeJob.status === "done"
              ? "success"
              : activeJob.status === "failed"
                ? "error"
                : "info"
          }
          showIcon
          message={`回测任务 #${activeJob.id} 状态：${JOB_STATUS_LABELS[activeJob.status] ?? activeJob.status}`}
          description={activeJob.errorMessage ?? undefined}
        />
      )}
    </Form>
  );
}