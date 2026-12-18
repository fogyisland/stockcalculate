"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  App,
  Button,
  Empty,
  Input,
  Modal,
  Select,
  Space,
  Spin,
  Tag,
} from "antd";
import {
  PlusOutlined,
  SearchOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import { useRealtimeWs } from "@/lib/use-realtime-ws";
import { RealtimeQuoteRow } from "@/components/RealtimeQuoteRow";
import { REALTIME_WS_PATH } from "@/realtime-server/paths";
import { apiErrorMessage, httpStatusFallback } from "@/lib/ui-errors";
import type { Quote, ServerMessage } from "@/realtime-server/types";

const MAX_WATCHLIST = 200;
const SEARCH_DEBOUNCE_MS = 250;

function resolveWsUrl(): string {
  const configured = process.env.NEXT_PUBLIC_REALTIME_WS_URL?.trim();
  if (configured) return configured;
  if (typeof window === "undefined") return `ws://localhost:3855${REALTIME_WS_PATH}`;
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}${REALTIME_WS_PATH}`;
}

interface StockSearchHit {
  code: string;
  name: string;
  market: string;
}

type SortMode = "default" | "changeDesc" | "changeAsc";

const SORT_OPTIONS: { value: SortMode; label: string }[] = [
  { value: "default", label: "自选顺序" },
  { value: "changeDesc", label: "涨幅从高到低" },
  { value: "changeAsc", label: "涨幅从低到高" },
];

const WS_STATUS_META: Record<string, { label: string; className: string }> = {
  open: { label: "实时推送已连接", className: "conn-open" },
  connecting: { label: "正在连接行情服务", className: "conn-connecting" },
  reconnecting: { label: "连接中断，正在重连", className: "conn-reconnecting" },
  closed: { label: "行情连接已关闭", className: "conn-closed" },
};

function changePercent(quote: Quote | undefined): number | null {
  if (!quote || quote.prev_close <= 0) return null;
  return ((quote.price - quote.prev_close) / quote.prev_close) * 100;
}

async function readJson<T>(response: Response): Promise<T> {
  try {
    return (await response.json()) as T;
  } catch (err) {
    console.error("realtime response JSON parse failed:", err);
    return {} as T;
  }
}

export function RealtimePage() {
  const { message } = App.useApp();
  const [codes, setCodes] = useState<string[]>([]);
  const [quotes, setQuotes] = useState<Record<string, Quote>>({});
  // nameFallback[code] = last-seen name from the search Modal — survives until
  // the first WS snapshot arrives for that code (which carries the real name).
  const [nameFallback, setNameFallback] = useState<Record<string, string>>({});
  const [trading, setTrading] = useState(true);
  const [statusReason, setStatusReason] = useState<string | null>(null);
  const [loadingWatchlist, setLoadingWatchlist] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [keyword, setKeyword] = useState("");
  const [sortMode, setSortMode] = useState<SortMode>("default");
  const [loadingDefaults, setLoadingDefaults] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [searchQ, setSearchQ] = useState("");
  const [hits, setHits] = useState<StockSearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [addingCode, setAddingCode] = useState<string | null>(null);
  const removingRef = useRef(false);
  const searchSeqRef = useRef(0);

  const onMessage = useCallback((msg: ServerMessage) => {
    if (msg.type === "snapshot" || msg.type === "update") {
      setQuotes((prev) => ({ ...prev, ...msg.quotes }));
    } else if (msg.type === "status") {
      setTrading(msg.trading);
      setStatusReason(msg.reason);
    }
  }, []);

  const { send, status } = useRealtimeWs({
    url: resolveWsUrl(),
    onMessage,
    onAuthFailed: () => {
      window.location.href = "/login";
    },
  });

  // Merge snapshot quotes without overwriting newer WS pushes ("按 timestamp 取新").
  const mergeSnapshot = useCallback(
    async (targetCodes: string[]) => {
      if (targetCodes.length === 0) return;
      try {
        const r = await fetch(`/api/realtime/snapshot?codes=${targetCodes.join(",")}`);
        if (!r.ok) throw new Error(httpStatusFallback(r.status, "加载最新快照"));
        const { quotes: snapshot } = await readJson<{ quotes?: Record<string, Quote> }>(r);
        if (!snapshot) return;
        setQuotes((prev) => {
          const merged = { ...prev };
          for (const [code, quote] of Object.entries(snapshot)) {
            const existing = merged[code];
            if (!existing || quote.timestamp >= existing.timestamp) {
              merged[code] = quote;
            }
          }
          return merged;
        });
      } catch (err) {
        console.error("load realtime snapshot failed:", err);
        message.warning("最新快照加载失败，等待实时推送补齐");
      }
    },
    [message],
  );

  // Mount: fetch watchlist + snapshot.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      setLoadingWatchlist(true);
      setListError(null);
      try {
        const r1 = await fetch("/api/realtime/watchlist");
        if (!r1.ok) throw new Error(httpStatusFallback(r1.status, "加载自选股"));
        const { codes: initial } = await readJson<{ codes?: string[] }>(r1);
        const safeCodes = Array.isArray(initial) ? initial : [];
        if (cancelled) return;
        setCodes(safeCodes);
        if (safeCodes.length > 0) {
          await mergeSnapshot(safeCodes);
        }
      } catch (err) {
        console.error("load realtime watchlist failed:", err);
        if (!cancelled) {
          setListError(
            err instanceof Error ? `自选股加载失败：${err.message}` : "自选股加载失败，请检查网络后重试",
          );
        }
      } finally {
        if (!cancelled) setLoadingWatchlist(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mergeSnapshot, reloadKey]);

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

  const removeCode = useCallback(async (code: string) => {
    if (removingRef.current) return;
    removingRef.current = true;
    try {
      const r = await fetch(`/api/realtime/watchlist/${code}`, { method: "DELETE" });
      const payload = await readJson<{ codes?: string[]; error?: string }>(r);
      if (!r.ok) throw new Error(apiErrorMessage(payload.error, httpStatusFallback(r.status, "移除自选股")));
      setCodes(payload.codes ?? []);
      setQuotes((prev) => {
        if (!(code in prev)) return prev;
        const next = { ...prev };
        delete next[code];
        return next;
      });
      setNameFallback((prev) => {
        if (!(code in prev)) return prev;
        const next = { ...prev };
        delete next[code];
        return next;
      });
      send({ action: "unsubscribe", codes: [code] });
      syncedRef.current.delete(code);
      message.success(`已移除 ${code}`);
    } catch (err) {
      console.error("remove watchlist code failed:", err);
      message.error(err instanceof Error ? `移除失败：${err.message}` : "移除失败");
    } finally {
      removingRef.current = false;
    }
  }, [message, send]);

  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    },
    []
  );

  const closeAddModal = () => {
    setAddOpen(false);
    setSearchQ("");
    setHits([]);
    setSearching(false);
    setSearchError(null);
    searchSeqRef.current += 1;
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
  };

  // Add single code via Modal hit
  const addCode = async (code: string, name: string) => {
    if (codes.includes(code)) {
      message.info(`${code} 已在自选股中`);
      return;
    }
    if (codes.length >= MAX_WATCHLIST) {
      message.warning(`自选股最多 ${MAX_WATCHLIST} 只`);
      return;
    }
    setAddingCode(code);
    try {
      const r = await fetch("/api/realtime/watchlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const payload = await readJson<{ codes?: string[]; error?: string }>(r);
      if (!r.ok) throw new Error(apiErrorMessage(payload.error, httpStatusFallback(r.status, "添加自选股")));
      const nextCodes = Array.isArray(payload.codes) ? payload.codes : codes;
      setCodes(nextCodes);
      void mergeSnapshot([code]);
      setNameFallback((prev) => ({ ...prev, [code]: name }));
      closeAddModal();
      message.success(`已添加 ${code} ${name}`);
    } catch (err) {
      console.error("add watchlist code failed:", err);
      message.error(err instanceof Error ? `添加失败：${err.message}` : "添加失败");
    } finally {
      setAddingCode(null);
    }
  };

  // Use default Top-30 list
  const loadDefaults = async () => {
    setLoadingDefaults(true);
    try {
      const r = await fetch("/api/realtime/default-list", { method: "PUT" });
      if (!r.ok) throw new Error(httpStatusFallback(r.status, "加载默认关注列表"));
      const payload = await readJson<{ codes?: string[]; added?: number }>(r);
      const nextCodes = Array.isArray(payload.codes) ? payload.codes : codes;
      const addedCodes = nextCodes.filter((c) => !codes.includes(c));
      setCodes(nextCodes);
      if (addedCodes.length > 0) {
        void mergeSnapshot(addedCodes);
      }
      if ((payload.added ?? 0) === 0 && codes.length > 0) {
        message.info("默认关注股票已全部在自选股中");
      } else {
        message.success(`已添加 ${payload.added ?? 0} 只默认关注股票`);
      }
    } catch (err) {
      console.error("load default watchlist failed:", err);
      message.error(
        err instanceof Error ? `获取默认列表失败：${err.message}` : "获取默认列表失败，请稍后重试",
      );
    } finally {
      setLoadingDefaults(false);
    }
  };

  const onSearch = (value: string) => {
    setSearchQ(value);
    setSearchError(null);
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    const trimmed = value.trim();
    const seq = ++searchSeqRef.current;
    // 输入变化立即清空旧结果，避免误点与关键词不符的旧股票。
    setHits([]);
    if (trimmed.length === 0) {
      setSearching(false);
      return;
    }
    setSearching(true);
    searchTimerRef.current = setTimeout(() => {
      void (async () => {
        try {
          const r = await fetch(`/api/stocks/search?q=${encodeURIComponent(trimmed)}`);
          if (!r.ok) throw new Error(httpStatusFallback(r.status, "搜索"));
          const data = await readJson<{ items?: StockSearchHit[] }>(r);
          if (searchSeqRef.current !== seq) return;
          setHits(Array.isArray(data.items) ? data.items : []);
        } catch (err) {
          console.error("stock search failed:", err);
          if (searchSeqRef.current === seq) {
            setHits([]);
            setSearchError("搜索失败，请稍后重试");
          }
        } finally {
          if (searchSeqRef.current === seq) setSearching(false);
        }
      })();
    }, SEARCH_DEBOUNCE_MS);
  };

  const visibleCodes = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    const filtered = kw
      ? codes.filter((code) => {
          const name = (quotes[code]?.name ?? nameFallback[code] ?? "").toLowerCase();
          return code.toLowerCase().includes(kw) || name.includes(kw);
        })
      : codes;
    if (sortMode === "default") return filtered;
    return [...filtered].sort((left, right) => {
      const pctLeft = changePercent(quotes[left]);
      const pctRight = changePercent(quotes[right]);
      if (pctLeft === null && pctRight === null) return 0;
      if (pctLeft === null) return 1;
      if (pctRight === null) return -1;
      return sortMode === "changeDesc" ? pctRight - pctLeft : pctLeft - pctRight;
    });
  }, [codes, keyword, quotes, nameFallback, sortMode]);

  const wsMeta = WS_STATUS_META[status] ?? {
    label: status,
    className: "conn-closed",
  };
  const trimmedQuery = searchQ.trim();

  const summary = useMemo(() => {
    let up = 0;
    let down = 0;
    let flat = 0;
    let quoted = 0;
    for (const code of codes) {
      const pct = changePercent(quotes[code]);
      if (pct === null) continue;
      quoted += 1;
      if (pct > 0) up += 1;
      else if (pct < 0) down += 1;
      else flat += 1;
    }
    return { up, down, flat, quoted };
  }, [codes, quotes]);

  return (
    <div className="page-stack">
      <div className="page-head">
        <div>
          <h1 className="page-title">实时行情</h1>
          <p className="page-subtitle">
            盘中每 3 秒推送一次自选股最新报价，最多关注 {MAX_WATCHLIST} 只标的
          </p>
        </div>
        <div className="page-head-actions">
          <span className={`conn-pill ${wsMeta.className}`} role="status">
            <i />
            {wsMeta.label}
          </span>
          <Button
            icon={<ThunderboltOutlined />}
            onClick={() => void loadDefaults()}
            loading={loadingDefaults}
          >
            Top 30 默认关注
          </Button>
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => setAddOpen(true)}
            disabled={codes.length >= MAX_WATCHLIST}
          >
            添加股票
          </Button>
        </div>
      </div>

      {status !== "open" ? (
        <Alert
          type={status === "connecting" ? "info" : "warning"}
          showIcon
          message={wsMeta.label}
          description={
            status === "connecting"
              ? "连接成功后会自动订阅自选股并接收盘中报价。"
              : "实时推送暂不可用，列表展示最近一次快照报价；连接恢复后会自动重新订阅。"
          }
        />
      ) : null}

      {!trading ? (
        <Alert
          type="info"
          showIcon
          message={statusReason ?? "当前为非交易时段"}
          description="自选股仍展示最近报价；交易时段开始后会自动恢复推送。"
        />
      ) : null}

      {listError ? (
        <Alert
          type="error"
          showIcon
          message={listError}
          action={
            <Button
              size="small"
              loading={loadingWatchlist}
              onClick={() => setReloadKey((value) => value + 1)}
            >
              重试
            </Button>
          }
        />
      ) : null}

      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title">
            自选股
            <span className="panel-count">
              {codes.length}/{MAX_WATCHLIST}
            </span>
          </h2>
          <div className="filter-bar">
            <Input
              allowClear
              prefix={<SearchOutlined />}
              placeholder="筛选代码或名称"
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              style={{ width: 180 }}
              aria-label="筛选自选股"
            />
            <Select
              value={sortMode}
              onChange={setSortMode}
              options={SORT_OPTIONS}
              style={{ width: 152 }}
              aria-label="排序方式"
            />
          </div>
        </div>

        {!loadingWatchlist && codes.length > 0 ? (
          <div className="rt-summary-strip" aria-label="自选股涨跌分布">
            <span className="rt-summary-item">
              已报价 <span className="rt-summary-num">{summary.quoted}/{codes.length}</span>
            </span>
            <span className="rt-summary-item">
              上涨 <span className="rt-summary-num text-up">{summary.up}</span>
            </span>
            <span className="rt-summary-item">
              平盘 <span className="rt-summary-num">{summary.flat}</span>
            </span>
            <span className="rt-summary-item">
              下跌 <span className="rt-summary-num text-down">{summary.down}</span>
            </span>
          </div>
        ) : null}

        {loadingWatchlist ? (
          <div className="panel-loading">
            <Spin />
          </div>
        ) : codes.length === 0 && listError ? null : codes.length === 0 ? (
          <div className="empty-state">
            <ThunderboltOutlined className="empty-icon" />
            <div className="empty-title">还没有添加自选股</div>
            <p className="empty-desc">
              搜索股票代码或名称加入自选，或一键加载 Top 30 默认关注列表。
            </p>
            <Space wrap>
              <Button
                type="primary"
                icon={<PlusOutlined />}
                onClick={() => setAddOpen(true)}
              >
                添加股票
              </Button>
              <Button
                icon={<ThunderboltOutlined />}
                onClick={() => void loadDefaults()}
                loading={loadingDefaults}
              >
                Top 30 默认关注
              </Button>
            </Space>
          </div>
        ) : visibleCodes.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={`没有匹配 “${keyword.trim()}” 的自选股`}
            style={{ padding: "28px 0" }}
          />
        ) : (
          <div className="table-scroll">
            <table className="rt-table">
              <thead>
                <tr>
                  <th>代码</th>
                  <th>名称</th>
                  <th className="rt-num">最新价</th>
                  <th className="rt-num">涨跌</th>
                  <th className="rt-num">涨跌幅</th>
                  <th className="rt-num">成交量</th>
                  <th className="rt-num">成交额</th>
                  <th className="rt-num">时间</th>
                  <th className="rt-action">操作</th>
                </tr>
              </thead>
              <tbody>
                {visibleCodes.map((code) => (
                  <RealtimeQuoteRow
                    key={code}
                    code={code}
                    nameFallback={nameFallback[code]}
                    quote={quotes[code]}
                    removing={removingRef.current}
                    onRemove={removeCode}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <Modal
        title="添加股票"
        open={addOpen}
        onCancel={closeAddModal}
        footer={null}
        destroyOnHidden
        width={520}
      >
        <Input.Search
          placeholder="输入股票代码或名称"
          value={searchQ}
          onChange={(event) => onSearch(event.target.value)}
          allowClear
          loading={searching}
          autoFocus
          aria-label="搜索股票代码或名称"
        />
        <div className="stock-hit-list">
          {searching && hits.length === 0 ? (
            <div className="search-hint">
              <Spin size="small" /> 搜索中…
            </div>
          ) : null}
          {!searching && trimmedQuery.length === 0 ? (
            <div className="search-hint">输入代码或名称后，点击搜索结果即可加入自选股</div>
          ) : null}
          {!searching && trimmedQuery.length > 0 && hits.length === 0 && !searchError ? (
            <div className="search-hint">没有找到匹配的股票</div>
          ) : null}
          {searchError ? <div className="search-hint search-hint-error">{searchError}</div> : null}
          {hits.map((hit) => {
            const exists = codes.includes(hit.code);
            const isAdding = addingCode === hit.code;
            return (
              <button
                type="button"
                key={hit.code}
                className={`stock-hit${exists ? " is-added" : ""}`}
                disabled={exists || addingCode !== null || searching}
                onClick={() => void addCode(hit.code, hit.name)}
              >
                <span className="stock-hit-main">
                  <strong>{hit.code}</strong>
                  <span>{hit.name}</span>
                </span>
                <span className="stock-hit-side">
                  {exists ? <Tag>已在自选</Tag> : isAdding ? <Spin size="small" /> : <Tag>{hit.market}</Tag>}
                </span>
              </button>
            );
          })}
        </div>
      </Modal>
    </div>
  );
}
