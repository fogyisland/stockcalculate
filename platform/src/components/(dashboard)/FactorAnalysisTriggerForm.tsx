"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Form, DatePicker, InputNumber, Button, message } from "antd";
import dayjs from "dayjs";

export default function FactorAnalysisTriggerForm() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [form] = Form.useForm();

  const onSubmit = async (vals: { endDate: dayjs.Dayjs; lookback: number }) => {
    setBusy(true);
    try {
      const endDate = vals.endDate.format("YYYYMMDD");
      const res = await fetch("/api/admin/factors/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endDate, lookback: vals.lookback }),
      });
      if (res.status === 201) {
        const data = await res.json();
        message.success(`Factor analysis triggered (jobId=${data.jobId})`);
        router.push(`/jobs/${data.jobId}`);
      } else {
        const err = await res.json().catch(() => ({}));
        message.error(`Trigger failed: ${err?.error?.message ?? res.status}`);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Form
      form={form}
      layout="inline"
      onFinish={onSubmit}
      initialValues={{
        endDate: dayjs().subtract(1, "day"),
        lookback: 252,
      }}
    >
      <Form.Item label="End date" name="endDate" rules={[{ required: true }]}>
        <DatePicker disabled={busy} />
      </Form.Item>
      <Form.Item label="Lookback (days)" name="lookback" rules={[{ required: true }]}>
        <InputNumber min={20} max={730} step={30} disabled={busy} />
      </Form.Item>
      <Form.Item>
        <Button type="primary" htmlType="submit" loading={busy}>
          Run factor analysis
        </Button>
      </Form.Item>
    </Form>
  );
}