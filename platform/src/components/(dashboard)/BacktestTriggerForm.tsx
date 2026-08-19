"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Form, DatePicker, Select, Button, message } from "antd";
import dayjs, { Dayjs } from "dayjs";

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
    if (!startDate || !endDate) {
      message.error("请选择起始和结束日期");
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
      if (r.status !== 201) {
        const body = await r.json().catch(() => null);
        const msg = body?.message ?? body?.error ?? `HTTP ${r.status}`;
        message.error(`提交失败: ${msg}`);
        return;
      }
      const data = await r.json();
      router.push(`/jobs/${data.job.id}`);
    } catch (e) {
      message.error(`提交失败: ${(e as Error).message}`);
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
        />
      </Form.Item>
      <Form.Item label="结束日期" required>
        <DatePicker
          value={endDate}
          onChange={setEndDate}
          disabled={busy}
          style={{ width: "100%" }}
          format="YYYY-MM-DD"
        />
      </Form.Item>
      <Form.Item label="策略" required>
        <Select
          value={strategy}
          onChange={setStrategy}
          disabled={busy}
          options={STRATEGIES}
        />
      </Form.Item>
      <Form.Item label="模型版本" required>
        <Select
          value={modelVersion}
          onChange={setModelVersion}
          disabled={busy}
          options={MODEL_VERSIONS}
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