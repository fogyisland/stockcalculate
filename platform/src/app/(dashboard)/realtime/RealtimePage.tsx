"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Input,
  Modal,
  Space,
  Tag,
  Typography,
  message,
} from "antd";
import { useRealtimeWs } from "@/lib/use-realtime-ws";
import { RealtimeQuoteRow } from "@/components/RealtimeQuoteRow";
import type { Quote, ServerMessage } from "@/realtime-server/types";

const WS_URL = process.env.NEXT_PUBLIC_REALTIME_WS_URL ?? "ws://localhost:9002";
const MAX_WATCHLIST = 200;
const SEARCH_DEBOUNCE_MS = 250;

interface StockSearchHit {
  code: string;
  name: string;
  market: string;
}

export function RealtimePage() {
  const [codes, setCodes] = useState<string[]>([]);
  const [quotes, setQuotes] = useState<Record<string, Quote>>({});
  // nameFallback[code] = last-seen name from the search Modal — survives until
  // the first WS snapshot arrives for that code (which carries the real name).
  const [nameFallback, setNameFallback] = useState<Record<string, string>>({});
  const [trading, setTrading] = useState(true);
  const [statusReason, setStatusReason] = useState<string | null>(null);
  const [wsStatus, setWsStatus] = useState<string>("connecting");
  const [addOpen, setAddOpen] = useState(false);
  const [searchQ, setSearchQ] = useState("");
  const [hits, setHits] = useState<StockSearchHit[]>([]);
  const [searching, setSearching] = useState(false);

  const onMessage = useCallback((msg: ServerMessage) => {
    if (msg.type === "snapshot" || msg.type === "update") {
      setQuotes((prev) => ({ ...prev, ...msg.quotes }));
    } else if (msg.type === "status") {
      setTrading(msg.trading);
      setStatusReason(msg.reason);
    }
  }, []);

  const { send, status } = useRealtimeWs({
    url: WS_URL,
    onMessage,
    onAuthFailed: () => {
      window.location.href = "/login";
    },
  });
  useEffect(() => setWsStatus(status), [status]);

  // Mount: fetch watchlist + snapshot.
  useEffect(() => {
    void (async () => {
      const r1 = await fetch("/api/realtime/watchlist");
      if (!r1.ok) return;
      const { codes: initial } = (await r1.json()) as { codes: string[] };
      setCodes(initial);
      if (initial.length > 0) {
        const r2 = await fetch(`/api/realtime/snapshot?codes=${initial.join(",")}`);
        if (r2.ok) {
          const { quotes: snap } = (await r2.json()) as { quotes: Record<string, Quote> };
          setQuotes(snap ?? {});
        }
      }
    })();
  }, []);

  // Subscribe delta: send only codes not yet known to the server. Reset the
  // tracker on every (re)connect (status transits through "connecting" again)
  // so a stale `synced` set doesn't outlive a dropped subscription.
  const syncedRef = useRef<Set<string>>(new Set());
  const prevStatusRef = useRef<string>("connecting");
  useEffect(() => {
    const justConnected =
      status === "open" && prevStatusRef.current !== "open";
    if (justConnected) {
      syncedRef.current = new Set();
    }
    prevStatusRef.current = status;

    if (status === "open" && codes.length > 0) {
      const delta = codes.filter((c) => !syncedRef.current.has(c));
      if (delta.length > 0) {
        send({ action: "subscribe", codes: delta });
        for (const c of delta) syncedRef.current.add(c);
      }
    }
  }, [status, codes, send]);

  // Unsubscribe when removing a code
  const removeCode = async (code: string) => {
    const r = await fetch(`/api/realtime/watchlist/${code}`, { method: "DELETE" });
    if (!r.ok) {
      message.error("删除失败");
      return;
    }
    const { codes: next } = (await r.json()) as { codes: string[] };
    setCodes(next);
    send({ action: "unsubscribe", codes: [code] });
    syncedRef.current.delete(code);
  };

  // Add single code via Modal hit
  const addCode = async (code: string, name: string) => {
    const r = await fetch("/api/realtime/watchlist", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    });
    if (!r.ok) {
      const e = (await r.json().catch(() => ({}))) as { error?: string };
      message.error(e.error ?? "添加失败");
      return;
    }
    const { codes: next } = (await r.json()) as { codes: string[] };
    setCodes(next);
    setNameFallback((prev) => ({ ...prev, [code]: name }));
    // Subscribe delta handled by the effect above
    setAddOpen(false);
    setSearchQ("");
    setHits([]);
    message.success(`已添加 ${code}`);
  };

  // Use default Top-30 list
  const useDefaults = async () => {
    setSearching(true);
    try {
      const r = await fetch("/api/realtime/default-list");
      if (!r.ok) {
        message.error("获取默认列表失败");
        return;
      }
      const { codes: defaults } = (await r.json()) as { codes: string[] };
      // Merge: union of existing + defaults, dedup, cap at MAX_WATCHLIST.
      const merged = Array.from(new Set([...codes, ...defaults])).slice(0, MAX_WATCHLIST);
      // Persist any new codes to the server. Backend POST /api/realtime/watchlist
      // accepts a single 6-digit `code` per request, so fire parallel requests
      // for each missing code. Per-call failures are caught and ignored so one
      // bad code doesn't sink the whole batch.
      const toAdd = merged.filter((c) => !codes.includes(c));
      if (toAdd.length > 0) {
        const results = await Promise.all(
          toAdd.map(async (c) => {
            try {
              const r2 = await fetch("/api/realtime/watchlist", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ code: c }),
              });
              return { code: c, ok: r2.ok };
            } catch {
              return { code: c, ok: false };
            }
          })
        );
        const failed = results.filter((x) => !x.ok);
        if (failed.length > 0) {
          message.warning(`默认列表有 ${failed.length} 只添加失败，已跳过`);
        }
      }
      setCodes(merged);
      message.success(`已加载 ${defaults.length} 只默认股票`);
    } finally {
      setSearching(false);
    }
  };

  // Debounced search
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
  }, []);
  const onSearch = (q: string) => {
    setSearchQ(q);
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    if (q.trim().length < 1) {
      setHits([]);
      return;
    }
    searchTimerRef.current = setTimeout(() => {
      void (async () => {
        const r = await fetch(`/api/stocks/search?q=${encodeURIComponent(q)}`);
        if (!r.ok) return;
        const data = (await r.json()) as { items: StockSearchHit[] };
        setHits(data.items ?? []);
      })();
    }, SEARCH_DEBOUNCE_MS);
  };

  return (
    <Space direction="vertical" style={{ width: "100%" }} size="middle">
      <Space style={{ justifyContent: "space-between", width: "100%" }}>
        <Typography.Title level={3} style={{ margin: 0 }}>
          实时行情
        </Typography.Title>
        <Space>
          <Tag color={wsStatus === "open" ? "green" : wsStatus === "reconnecting" ? "orange" : "default"}>
            WS: {wsStatus}
          </Tag>
          <Button onClick={useDefaults} loading={searching}>
            使用 Top 30 默认关注
          </Button>
          <Button
            type="primary"
            onClick={() => setAddOpen(true)}
            disabled={codes.length >= MAX_WATCHLIST}
          >
            + 添加股票
          </Button>
        </Space>
      </Space>

      {!trading && statusReason ? (
        <Alert type="info" showIcon message={statusReason} description="自选股仍展示最近报价；交易时段开始后会自动恢复推送。" />
      ) : null}

      <Card size="small" title={`自选股 (${codes.length}/${MAX_WATCHLIST})`}>
        {codes.length === 0 ? (
          <Space direction="vertical">
            <Typography.Text type="secondary">还没有添加股票。</Typography.Text>
            <Space>
              <Button type="primary" onClick={() => setAddOpen(true)}>+ 添加股票</Button>
              <Button onClick={useDefaults} loading={searching}>使用 Top 30 默认关注</Button>
            </Space>
          </Space>
        ) : (
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ borderBottom: "1px solid #f0f0f0", color: "#666" }}>
                <th style={{ textAlign: "left", padding: "6px 8px" }}>代码</th>
                <th style={{ textAlign: "left", padding: "6px 8px" }}>名称</th>
                <th style={{ textAlign: "right", padding: "6px 8px" }}>最新价</th>
                <th style={{ textAlign: "right", padding: "6px 8px" }}>涨跌</th>
                <th style={{ textAlign: "right", padding: "6px 8px" }}>涨跌幅</th>
                <th style={{ textAlign: "right", padding: "6px 8px" }}>成交量</th>
                <th style={{ textAlign: "right", padding: "6px 8px" }}>成交额</th>
                <th style={{ textAlign: "right", padding: "6px 8px" }}>时间</th>
                <th style={{ textAlign: "center", padding: "6px 8px" }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {codes.map((code) => (
                <RealtimeQuoteRow
                  key={code}
                  code={code}
                  nameFallback={nameFallback[code]}
                  quote={quotes[code]}
                  onRemove={() => removeCode(code)}
                />
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <Modal
        title="添加股票"
        open={addOpen}
        onCancel={() => setAddOpen(false)}
        footer={null}
        destroyOnHidden
      >
        <Input.Search
          placeholder="输入股票代码或名称"
          value={searchQ}
          onChange={(e) => onSearch(e.target.value)}
          autoFocus
        />
        <div style={{ marginTop: 12, maxHeight: 300, overflow: "auto" }}>
          {hits.map((h) => (
            <div
              key={h.code}
              style={{
                padding: "8px 4px",
                borderBottom: "1px solid #f0f0f0",
                cursor: "pointer",
                display: "flex",
                justifyContent: "space-between",
              }}
              onClick={() => addCode(h.code, h.name)}
            >
              <span>{h.code} {h.name}</span>
              <Tag>{h.market}</Tag>
            </div>
          ))}
        </div>
      </Modal>
    </Space>
  );
}