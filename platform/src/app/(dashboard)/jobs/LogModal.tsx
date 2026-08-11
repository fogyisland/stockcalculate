"use client";
import { useEffect, useState, useRef } from "react";
import { Modal, Button, Space, Spin } from "antd";

interface Props {
  jobId: number | null;
  open: boolean;
  onClose: () => void;
}

export function LogModal({ jobId, open, onClose }: Props) {
  const [lines, setLines] = useState<string[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(false);
  const pollRef = useRef<NodeJS.Timeout | null>(null);
  const offsetRef = useRef(0);

  const LIMIT = 100;

  const fetchLogs = async (id: number, off: number) => {
    setLoading(true);
    try {
      const r = await fetch(`/api/jobs/${id}/logs?offset=${off}&limit=${LIMIT}`);
      if (r.ok) {
        const d = await r.json();
        setLines(d.lines || []);
        setTotal(d.total || 0);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open || jobId === null) return;
    setOffset(0);
    offsetRef.current = 0;
    void fetchLogs(jobId, 0);
    pollRef.current = setInterval(() => {
      void fetchLogs(jobId, offsetRef.current);
    }, 5000);
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [open, jobId]);

  const prev = () => {
    if (jobId === null) return;
    const next = Math.max(0, offset - LIMIT);
    setOffset(next);
    offsetRef.current = next;
    void fetchLogs(jobId, next);
  };
  const nextPg = () => {
    if (jobId === null) return;
    if (offset + LIMIT >= total) return;
    const nextOff = offset + LIMIT;
    setOffset(nextOff);
    offsetRef.current = nextOff;
    void fetchLogs(jobId, nextOff);
  };

  return (
    <Modal
      title={`日志 #${jobId}`}
      open={open}
      onCancel={onClose}
      footer={null}
      width={800}
    >
      <Space style={{ marginBottom: 8 }}>
        <Button onClick={prev} disabled={offset === 0}>上一页</Button>
        <span>
          {total === 0 ? "0" : `${offset + 1}-${Math.min(offset + LIMIT, total)} / ${total}`}
        </span>
        <Button onClick={nextPg} disabled={offset + LIMIT >= total}>下一页</Button>
      </Space>
      <Spin spinning={loading}>
        <pre
          style={{
            background: "#1e1e1e",
            color: "#d4d4d4",
            padding: 12,
            borderRadius: 4,
            maxHeight: 500,
            overflow: "auto",
            fontSize: 12,
            fontFamily: "monospace",
          }}
        >
          {lines.length === 0 ? "(暂无日志)" : lines.join("\n")}
        </pre>
      </Spin>
    </Modal>
  );
}
