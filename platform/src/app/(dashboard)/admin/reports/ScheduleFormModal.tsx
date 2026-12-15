"use client";
import { useState } from "react";
import {
  DatePicker,
  Form,
  Input,
  Modal,
  Radio,
  Select,
  message,
} from "antd";
import { CronExpressionParser } from "cron-parser";
import { REPORT_TYPES, REPORT_TYPE_LABEL } from "@/lib/report-types";
import type { ReportType } from "@/types/reports";

interface ScheduleParams {
  codes?: string[];
  query?: Record<string, unknown>;
  ownerUserId?: string;
  date?: string;
}

interface ScheduleRequestBody {
  type?: ReportType;
  cron?: string;
  params: Record<string, unknown>;
}

interface Props {
  editing: { id: number; type: ReportType; cron: string | null; params: ScheduleParams } | null;
  onClose: () => void;
  onSaved: () => void;
}

const CODE_RE = /^[0-9]{6}$/;

export function ScheduleFormModal({ editing, onClose, onSaved }: Props) {
  const [type, setType] = useState<ReportType>(editing?.type ?? "stock_research");
  const [cron, setCron] = useState(editing?.cron ?? "0 9 * * *");
  const [codes, setCodes] = useState<string[]>(editing?.params?.codes ?? []);
  const [query, setQuery] = useState<string>(
    editing?.params?.query ? JSON.stringify(editing.params.query, null, 2) : "{}",
  );
  const [ownerMode, setOwnerMode] = useState<"all" | "specific">(
    editing?.params?.ownerUserId ? "specific" : "all",
  );
  const [ownerUserId, setOwnerUserId] = useState<string | undefined>(editing?.params?.ownerUserId);
  const [dateMode, setDateMode] = useState<"yesterday" | "specific">(
    editing?.params?.date ? "specific" : "yesterday",
  );
  const [date, setDate] = useState<string | undefined>(editing?.params?.date);
  const [saving, setSaving] = useState(false);

  // cron 校验
  let cronError: string | null = null;
  if (!editing) {
    try {
      CronExpressionParser.parse(cron);
    } catch {
      cronError = "cron 表达式无效";
    }
  }

  // type 锁定在编辑模式
  const typeLocked = !!editing;

  async function save() {
    if (cronError) {
      message.error(cronError ?? "");
      return;
    }
    setSaving(true);

    const params: Record<string, unknown> = { type };
    if (type === "stock_research") {
      if (codes.length === 0 || codes.length > 10) {
        message.error("请选 1-10 个股票代码");
        setSaving(false);
        return;
      }
      if (!codes.every(c => CODE_RE.test(c))) {
        message.error("代码必须是 6 位数字");
        setSaving(false);
        return;
      }
      params.codes = codes;
    } else if (type === "screener_result") {
      try {
        params.query = JSON.parse(query);
      } catch {
        message.error("query 必须是合法 JSON");
        setSaving(false);
        return;
      }
    } else if (type === "watchlist_snapshot") {
      if (ownerMode === "specific") {
        if (!ownerUserId) {
          message.error("请指定用户");
          setSaving(false);
          return;
        }
        params.ownerUserId = ownerUserId;
      }
    } else if (type === "market_summary") {
      if (dateMode === "specific") {
        if (!date) {
          message.error("请选日期");
          setSaving(false);
          return;
        }
        params.date = date;
      }
    }

    try {
      const url = editing ? `/api/admin/reports/${editing.id}` : "/api/admin/reports";
      const method = editing ? "PATCH" : "POST";
      const body: ScheduleRequestBody = { params };
      if (!editing) {
        body.type = type;
        body.cron = cron;
      }
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        message.error(err.error ?? "保存失败");
        setSaving(false);
        return;
      }
      message.success("已保存");
      onSaved();
    } catch {
      message.error("网络错误");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      title={editing ? "编辑调度" : "新建调度"}
      onCancel={onClose}
      onOk={save}
      confirmLoading={saving}
      okText="保存"
      cancelText="取消"
      width={640}
    >
      <Form layout="vertical">
        <Form.Item label="报告类型" required>
          <Select
            value={type}
            onChange={setType}
            options={REPORT_TYPES.map(t => ({ value: t, label: REPORT_TYPE_LABEL[t] }))}
            disabled={typeLocked}
          />
        </Form.Item>

        <Form.Item label="Cron 表达式" required help={cronError ?? "5 字段: 分 时 日 月 周"}>
          <Input value={cron} onChange={e => setCron(e.target.value)} disabled={!!editing} />
        </Form.Item>

        {type === "stock_research" && (
          <Form.Item label="股票代码" required help="1-10 个, 6 位数字">
            <Select
              mode="tags"
              value={codes}
              onChange={(v) => setCodes(v as string[])}
              maxCount={10}
              placeholder="例: 000001, 600519"
            />
          </Form.Item>
        )}

        {type === "screener_result" && (
          <Form.Item label="Screener Query (JSON)" required>
            <Input.TextArea
              value={query}
              onChange={e => setQuery(e.target.value)}
              rows={6}
              placeholder='{"industry": "银行"}'
            />
          </Form.Item>
        )}

        {type === "watchlist_snapshot" && (
          <>
            <Form.Item label="范围">
              <Radio.Group value={ownerMode} onChange={e => setOwnerMode(e.target.value)}>
                <Radio value="all">全部用户</Radio>
                <Radio value="specific">指定用户</Radio>
              </Radio.Group>
            </Form.Item>
            {ownerMode === "specific" && (
              <Form.Item label="用户 ID" required>
                <Input value={ownerUserId ?? ""} onChange={e => setOwnerUserId(e.target.value)} />
              </Form.Item>
            )}
          </>
        )}

        {type === "market_summary" && (
          <>
            <Form.Item label="目标日期">
              <Radio.Group value={dateMode} onChange={e => setDateMode(e.target.value)}>
                <Radio value="yesterday">昨日</Radio>
                <Radio value="specific">指定日期</Radio>
              </Radio.Group>
            </Form.Item>
            {dateMode === "specific" && (
              <Form.Item label="日期" required>
                <DatePicker
                  onChange={(d) => setDate(d ? d.format("YYYY-MM-DD") : undefined)}
                  disabledDate={(d) => d.isAfter(new Date(), "day")}
                />
              </Form.Item>
            )}
          </>
        )}
      </Form>
    </Modal>
  );
}
