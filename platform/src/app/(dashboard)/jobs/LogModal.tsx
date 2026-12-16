"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Modal, Space, Spin } from "antd";
import { httpStatusFallback } from "@/lib/ui-errors";

interface Props {
  jobId: number | null;
  open: boolean;
  onClose: () => void;
}

interface LogResponse {
  lines?: string[];
  total?: number;
}

const LIMIT = 100;

export function LogModal({ jobId, open, onClose }: Props) {
  const [lines, setLines] = useState<string[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const offsetRef = useRef(0);
  const requestSeqRef = useRef(0);

  const fetchLogs = useCallback(async (id: number, nextOffset: number, silent = false) => {
    const seq = ++requestSeqRef.current;
    if (!silent) setLoading(true);
    try {
      const response = await fetch(`/api/jobs/${id}/logs?offset=${nextOffset}&limit=${LIMIT}`);
      if (!response.ok) throw new Error(httpStatusFallback(response.status, "加载日志"));
      let data: LogResponse = {};
      try {
        data = (await response.json()) as LogResponse;
      } catch (parseError) {
        console.error("job logs JSON parse failed:", parseError);
        throw new Error("返回内容无法解析");
      }
      if (requestSeqRef.current !== seq) return;
      setLines(Array.isArray(data.lines) ? data.lines : []);
      setTotal(typeof data.total === "number" ? data.total : 0);
      setError(null);
    } catch (err) {
      if (requestSeqRef.current !== seq) return;
      console.error("load job logs failed:", err);
      setError(err instanceof Error ? `日志加载失败：${err.message}` : "日志加载失败");
    } finally {
      if (!silent && requestSeqRef.current === seq) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open || jobId === null) return;
    setOffset(0);
    offsetRef.current = 0;
    requestSeqRef.current += 1;
    setLines([]);
    setTotal(0);
    setError(null);
    void fetchLogs(jobId, 0);
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        void fetchLogs(jobId, offsetRef.current, true);
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [open, jobId, fetchLogs]);

  const goToOffset = (nextOffset: number) => {
    if (jobId === null) return;
    const safeOffset = Math.max(0, nextOffset);
    setOffset(safeOffset);
    offsetRef.current = safeOffset;
    void fetchLogs(jobId, safeOffset);
  };

  return (
    <Modal
      title={`任务日志 #${jobId ?? "—"}`}
      open={open}
      onCancel={onClose}
      footer={null}
      width={820}
    >
      <Space wrap className="log-toolbar">
        <Button onClick={() => goToOffset(offset - LIMIT)} disabled={offset === 0}>
          上一页
        </Button>
        <span className="log-range">
          {total === 0 ? "0" : `${offset + 1}-${Math.min(offset + LIMIT, total)} / ${total}`}
        </span>
        <Button
          onClick={() => goToOffset(offset + LIMIT)}
          disabled={offset + LIMIT >= total}
        >
          下一页
        </Button>
        <Button onClick={() => jobId !== null && void fetchLogs(jobId, offset)} loading={loading}>
          刷新
        </Button>
      </Space>
      {error ? (
        <Alert
          type="error"
          showIcon
          message={error}
          style={{ marginBottom: 10 }}
          action={
            <Button
              size="small"
              onClick={() => jobId !== null && void fetchLogs(jobId, offset)}
            >
              重试
            </Button>
          }
        />
      ) : null}
      <Spin spinning={loading}>
        <pre className="log-view">{lines.length === 0 ? "(暂无日志)" : lines.join("\n")}</pre>
      </Spin>
    </Modal>
  );
}
