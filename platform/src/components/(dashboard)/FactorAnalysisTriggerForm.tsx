"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { App, Form, DatePicker, InputNumber, Button } from "antd";
import dayjs from "dayjs";
import { apiErrorMessage, httpStatusFallback } from "@/lib/ui-errors";

interface Props {
  onTriggered?: () => void;
}

export default function FactorAnalysisTriggerForm({ onTriggered }: Props) {
  const router = useRouter();
  const { message } = App.useApp();
  const [busy, setBusy] = useState(false);
  const [form] = Form.useForm();

  const onSubmit = async (vals: { endDate: dayjs.Dayjs; lookback: number }) => {
    if (busy) return;
    setBusy(true);
    try {
      const endDate = vals.endDate.format("YYYYMMDD");
      const res = await fetch("/api/admin/factors/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endDate, lookback: vals.lookback }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        jobId?: number;
        error?: string;
      };
      if (res.status === 201 && data.jobId) {
        message.success(`已提交因子分析任务 #${data.jobId}`);
        onTriggered?.();
        router.push(`/jobs?jobId=${encodeURIComponent(String(data.jobId))}`);
      } else {
        message.error(
          `提交失败：${apiErrorMessage(data.error, httpStatusFallback(res.status, "提交因子分析"))}`,
        );
      }
    } catch (err) {
      console.error("trigger factor analysis failed:", err);
      message.error("提交失败，请检查网络后重试");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Form
      form={form}
      layout="inline"
      onFinish={(values) => void onSubmit(values)}
      initialValues={{
        endDate: dayjs().subtract(1, "day"),
        lookback: 252,
      }}
    >
      <Form.Item label="结束日期" name="endDate" rules={[{ required: true }]}>
        <DatePicker disabled={busy} />
      </Form.Item>
      <Form.Item label="回看天数" name="lookback" rules={[{ required: true }]}>
        <InputNumber min={20} max={730} step={30} disabled={busy} />
      </Form.Item>
      <Form.Item>
        <Button type="primary" htmlType="submit" loading={busy}>
          运行因子分析
        </Button>
      </Form.Item>
    </Form>
  );
}
