"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { App, Form, DatePicker, Select, Button } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import { apiErrorMessage, httpStatusFallback } from "@/lib/ui-errors";

const STRATEGIES = [
  { label: "Top 5 Strong", value: "topN_5_strong" },
  { label: "Top 20 Strong", value: "topN_20_strong" },
  { label: "Top 50 Strong", value: "topN_50_strong" },
  { label: "Threshold Strong", value: "threshold_strong" },
  { label: "Long/Short Top10", value: "long_short_top10" },
];

const MODEL_VERSIONS = [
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
        job?: { id?: number };
      };
      if (r.status !== 201 || !body.job?.id) {
        const raw = body.error ?? body.message;
        message.error(
          `提交失败：${apiErrorMessage(raw, httpStatusFallback(r.status, "提交回测"))}`,
        );
        return;
      }
      message.success(`回测任务已提交 #${body.job.id}`);
      router.push(`/jobs?jobId=${encodeURIComponent(String(body.job.id))}`);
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
          options={MODEL_VERSIONS}
          aria-label="模型版本"
        />
      </Form.Item>
      <Form.Item>
        <Button type="primary" htmlType="submit" loading={busy} disabled={busy}>
          提交回测
        </Button>
      </Form.Item>
    </Form>
  );
}