"use client";
import { useState } from "react";
import {
  App,
  DatePicker,
  Form,
  Input,
  Modal,
  Radio,
  Select,
} from "antd";
import { CronExpressionParser } from "cron-parser";
import dayjs from "dayjs";
import { REPORT_TYPES, REPORT_TYPE_LABEL } from "@/lib/report-types";
import type { ReportType } from "@/types/reports";
import { apiErrorMessage, httpStatusFallback } from "@/lib/ui-errors";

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
const USER_ID_RE = /^[0-9]+$/;

export function ScheduleFormModal({ editing, onClose, onSaved }: Props) {
  const { message } = App.useApp();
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
    if (saving) return;
    if (cronError) {
      message.error(cronError);
      return;
    }

    const params: Record<string, unknown> = { type };
    if (type === "stock_research") {
      const trimmedCodes = codes.map((code) => code.trim());
      if (trimmedCodes.length === 0 || trimmedCodes.length > 10) {
        message.error("请选 1-10 个股票代码");
        return;
      }
      if (!trimmedCodes.every((c) => CODE_RE.test(c))) {
        message.error("代码必须是 6 位数字");
        return;
      }
      params.codes = trimmedCodes;
    } else if (type === "screener_result") {
      try {
        const parsed: unknown = JSON.parse(query);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          message.error("query 必须是 JSON 对象");
          return;
        }
        params.query = parsed as Record<string, unknown>;
      } catch {
        message.error("query 必须是合法 JSON");
        return;
      }
    } else if (type === "watchlist_snapshot") {
      if (ownerMode === "specific") {
        const trimmedOwner = (ownerUserId ?? "").trim();
        if (!trimmedOwner) {
          message.error("请指定用户");
          return;
        }
        if (!USER_ID_RE.test(trimmedOwner)) {
          message.error("用户 ID 必须是数字");
          return;
        }
        params.ownerUserId = trimmedOwner;
      }
    } else if (type === "market_summary") {
      if (dateMode === "specific") {
        if (!date) {
          message.error("请选日期");
          return;
        }
        params.date = date;
      }
    }

    setSaving(true);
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
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        message.error(apiErrorMessage(payload.error, httpStatusFallback(res.status, "保存调度")));
        return;
      }
      message.success("已保存");
      onSaved();
    } catch (err) {
      console.error("save report schedule failed:", err);
      message.error("网络错误，请检查连接后重试");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      title={editing ? "编辑调度" : "新建调度"}
      onCancel={() => {
        if (!saving) onClose();
      }}
      onOk={() => void save()}
      confirmLoading={saving}
      closable={!saving}
      maskClosable={!saving}
      cancelButtonProps={{ disabled: saving }}
      okText="保存"
      cancelText="取消"
      width={640}
    >
      <Form layout="vertical">
        <Form.Item label="报告类型" htmlFor="schedule-type" required>
          <Select
            id="schedule-type"
            value={type}
            onChange={setType}
            options={REPORT_TYPES.map((t) => ({ value: t, label: REPORT_TYPE_LABEL[t] }))}
            disabled={typeLocked}
            aria-label="报告类型"
          />
        </Form.Item>

        <Form.Item
          label="Cron 表达式"
          htmlFor="schedule-cron"
          required
          validateStatus={cronError ? "error" : undefined}
          help={cronError ?? "5 字段: 分 时 日 月 周"}
        >
          <Input
            id="schedule-cron"
            value={cron}
            onChange={(e) => setCron(e.target.value)}
            disabled={!!editing}
          />
        </Form.Item>

        {type === "stock_research" && (
          <Form.Item label="股票代码" htmlFor="schedule-codes" required help="1-10 个, 6 位数字">
            <Select
              id="schedule-codes"
              mode="tags"
              value={codes}
              onChange={(v) => setCodes(v as string[])}
              maxCount={10}
              placeholder="例: 000001, 600519"
              aria-label="股票代码"
            />
          </Form.Item>
        )}

        {type === "screener_result" && (
          <Form.Item label="Screener Query (JSON)" htmlFor="schedule-query" required>
            <Input.TextArea
              id="schedule-query"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              rows={6}
              placeholder='{"industry": "银行"}'
            />
          </Form.Item>
        )}

        {type === "watchlist_snapshot" && (
          <>
            <Form.Item label="范围">
              <Radio.Group
                value={ownerMode}
                onChange={(e) => setOwnerMode(e.target.value)}
                aria-label="快照范围"
              >
                <Radio value="all">全部用户</Radio>
                <Radio value="specific">指定用户</Radio>
              </Radio.Group>
            </Form.Item>
            {ownerMode === "specific" && (
              <Form.Item
                label="用户 ID"
                htmlFor="schedule-owner"
                required
                help="目标用户数字 ID"
              >
                <Input
                  id="schedule-owner"
                  value={ownerUserId ?? ""}
                  onChange={(e) => setOwnerUserId(e.target.value)}
                  inputMode="numeric"
                />
              </Form.Item>
            )}
          </>
        )}

        {type === "market_summary" && (
          <>
            <Form.Item label="目标日期">
              <Radio.Group
                value={dateMode}
                onChange={(e) => setDateMode(e.target.value)}
                aria-label="目标日期模式"
              >
                <Radio value="yesterday">昨日</Radio>
                <Radio value="specific">指定日期</Radio>
              </Radio.Group>
            </Form.Item>
            {dateMode === "specific" && (
              <Form.Item label="日期" htmlFor="schedule-date" required>
                <DatePicker
                  id="schedule-date"
                  value={date ? dayjs(date) : null}
                  onChange={(d) => setDate(d ? d.format("YYYY-MM-DD") : undefined)}
                  disabledDate={(d) => d.isAfter(new Date(), "day")}
                  aria-label="目标日期"
                />
              </Form.Item>
            )}
          </>
        )}
      </Form>
    </Modal>
  );
}
