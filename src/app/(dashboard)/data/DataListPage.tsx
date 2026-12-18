"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Alert, Button, Input, Select, Table, Tag } from "antd";
import type { TableProps } from "antd";
import { SearchOutlined } from "@ant-design/icons";
import { apiErrorMessage } from "@/lib/ui-errors";

interface Stock {
  code: string;
  name: string;
  market: "SH" | "SZ" | "BJ";
  industry: string | null;
  list_date: string;
  status: string;
}

const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];
const DEFAULT_PAGE_SIZE = 20;
const SEARCH_DEBOUNCE_MS = 300;

const MARKET_META: Record<Stock["market"], { label: string; color: string }> = {
  SH: { label: "上交所", color: "green" },
  SZ: { label: "深交所", color: "gold" },
  BJ: { label: "北交所", color: "purple" },
};

const MARKET_OPTIONS: { value: Stock["market"]; label: string }[] = [
  { value: "SH", label: "上交所" },
  { value: "SZ", label: "深交所" },
  { value: "BJ", label: "北交所" },
];

interface InitialQuery {
  market: Stock["market"] | undefined;
  query: string;
  page: number;
  pageSize: number;
}

function isMarket(value: string | null): value is Stock["market"] {
  return value === "SH" || value === "SZ" || value === "BJ";
}

function parseInitialQuery(): InitialQuery {
  if (typeof window === "undefined") {
    return { market: undefined, query: "", page: 1, pageSize: DEFAULT_PAGE_SIZE };
  }
  const params = new URLSearchParams(window.location.search);
  const marketParam = params.get("market");
  const pageParam = Number(params.get("page"));
  const pageSizeParam = Number(params.get("pageSize"));
  return {
    market: isMarket(marketParam) ? marketParam : undefined,
    query: (params.get("q") ?? "").trim(),
    page: Number.isInteger(pageParam) && pageParam > 0 ? pageParam : 1,
    pageSize: PAGE_SIZE_OPTIONS.includes(pageSizeParam) ? pageSizeParam : DEFAULT_PAGE_SIZE,
  };
}

export function DataListPage() {
  const router = useRouter();
  const [items, setItems] = useState<Stock[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [market, setMarket] = useState<Stock["market"] | undefined>();
  const [keyword, setKeyword] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  // Restore filters from the URL (set when returning from a K-line detail page).
  useEffect(() => {
    const initial = parseInitialQuery();
    setMarket(initial.market);
    setKeyword(initial.query);
    setQuery(initial.query);
    setPage(initial.page);
    setPageSize(initial.pageSize);
    setReady(true);
  }, []);

  useEffect(() => {
    if (!ready) return;
    const trimmed = keyword.trim();
    if (trimmed === query) return;
    const timer = setTimeout(() => {
      setQuery(trimmed);
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [keyword, query, ready]);

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    const params = new URLSearchParams({
      page: String(page),
      pageSize: String(pageSize),
    });
    if (market) params.set("market", market);
    if (query) params.set("q", query);

    // Keep the list URL in sync so returning from a detail page restores the view.
    window.history.replaceState(null, "", `${window.location.pathname}?${params.toString()}`);

    setLoading(true);
    void (async () => {
      try {
        const response = await fetch(`/api/stocks?${params.toString()}`, {
          signal: controller.signal,
          cache: "no-store",
        });
        if (!response.ok) {
          const payload = (await response.json().catch(() => ({}))) as { error?: string };
          throw new Error(apiErrorMessage(payload.error, `HTTP ${response.status}`));
        }
        const data = (await response.json()) as { items?: Stock[]; total?: number };
        if (controller.signal.aborted) return;
        setItems(Array.isArray(data.items) ? data.items : []);
        setTotal(typeof data.total === "number" ? data.total : 0);
        setError(null);
      } catch (err) {
        if (controller.signal.aborted) return;
        console.error("load stocks failed:", err);
        setItems([]);
        setError(err instanceof Error ? err.message : "加载股票列表失败");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [ready, page, pageSize, market, query, reloadKey]);

  const goDetail = (code: string) => {
    const search = typeof window === "undefined" ? "" : window.location.search;
    router.push(`/data/${code}${search}`);
  };

  const clearFilters = () => {
    setKeyword("");
    setQuery("");
    setMarket(undefined);
    setPage(1);
  };

  const columns: TableProps<Stock>["columns"] = [
    {
      title: "代码",
      dataIndex: "code",
      width: 110,
      render: (value: string) => (
        <Link
          className="code-cell"
          href={`/data/${encodeURIComponent(value)}${
            ready && typeof window !== "undefined" ? window.location.search : ""
          }`}
          onClick={(event) => event.stopPropagation()}
        >
          {value}
        </Link>
      ),
    },
    {
      title: "名称",
      dataIndex: "name",
      width: 170,
      render: (value: string) => <span className="name-cell">{value}</span>,
    },
    {
      title: "市场",
      dataIndex: "market",
      width: 100,
      render: (value: Stock["market"]) => {
        const meta = MARKET_META[value];
        return <Tag color={meta?.color}>{meta?.label ?? value}</Tag>;
      },
    },
    {
      title: "行业",
      dataIndex: "industry",
      width: 170,
      render: (value: string | null) => value || <span className="muted">—</span>,
    },
    {
      title: "上市日期",
      dataIndex: "list_date",
      width: 130,
      render: (value: string) => <span className="mono-cell">{value || "—"}</span>,
    },
    {
      title: "状态",
      dataIndex: "status",
      width: 100,
      render: (value: string) => (
        <Tag color={value === "在市" ? "green" : "default"}>{value}</Tag>
      ),
    },
    {
      title: "操作",
      key: "actions",
      width: 110,
      fixed: "right",
      render: (_value: unknown, record: Stock) => (
        <Button
          type="link"
          size="small"
          onClick={(event) => {
            event.stopPropagation();
            goDetail(record.code);
          }}
        >
          查看 K 线
        </Button>
      ),
    },
  ];

  const hasFilter = Boolean(market) || keyword.trim().length > 0;

  return (
    <div className="page-stack">
      <div className="page-head">
        <div>
          <h1 className="page-title">数据浏览</h1>
          <p className="page-subtitle">
            检索全市场股票，点击任意一行查看 K 线、复权走势与区间表现
          </p>
        </div>
        <div className="page-head-actions">
          <span className="date-chip">共 {total.toLocaleString("zh-CN")} 只标的</span>
        </div>
      </div>

      {error ? (
        <Alert
          type="error"
          showIcon
          message="加载股票列表失败"
          description={error}
          action={
            <Button size="small" onClick={() => setReloadKey((value) => value + 1)}>
              重试
            </Button>
          }
        />
      ) : null}

      <section className="panel">
        <div className="panel-head data-toolbar">
          <h2 className="panel-title">股票列表</h2>
          <div className="filter-bar">
            <Input
              allowClear
              prefix={<SearchOutlined />}
              placeholder="搜索代码或名称"
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              style={{ width: 220 }}
              aria-label="搜索股票代码或名称"
            />
            <Select
              allowClear
              placeholder="全部市场"
              value={market}
              onChange={(value: Stock["market"] | undefined) => {
                setMarket(value);
                setPage(1);
              }}
              options={MARKET_OPTIONS}
              style={{ width: 130 }}
              aria-label="按市场筛选"
            />
            {hasFilter ? (
              <Button type="link" size="small" onClick={clearFilters}>
                清除筛选
              </Button>
            ) : null}
          </div>
        </div>
        <Table<Stock>
          className="clickable-table"
          rowKey="code"
          loading={loading}
          columns={columns}
          dataSource={items}
          onRow={(record) => ({
            onClick: () => goDetail(record.code),
          })}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            pageSizeOptions: PAGE_SIZE_OPTIONS.map(String),
            showTotal: (count) => `共 ${count.toLocaleString("zh-CN")} 条`,
            onChange: (nextPage, nextPageSize) => {
              if (nextPageSize !== pageSize) {
                setPageSize(nextPageSize);
                setPage(1);
                return;
              }
              setPage(nextPage);
            },
          }}
          scroll={{ x: 900 }}
          locale={{
            emptyText: error
              ? "加载失败，请重试"
              : hasFilter
                ? "没有找到匹配的股票"
                : "暂无股票数据",
          }}
        />
      </section>
    </div>
  );
}
