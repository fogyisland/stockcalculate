"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import dynamic from "next/dynamic";
import {
  Alert,
  App,
  Button,
  Card,
  Col,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Radio,
  Row,
  Select,
  Space,
  Spin,
  Switch,
  Table,
  Tabs,
  Tag,
} from "antd";
import type { TableProps } from "antd";
import type { ScreenFilter, ScreenRow, SortSpec } from "@/lib/data-service";
import { apiErrorMessage, httpStatusFallback } from "@/lib/ui-errors";

const MeiHuaPage = dynamic(
  () => import("./MeiHuaPage").then((m) => m.MeiHuaPage),
  {
    ssr: false,
    loading: () => (
      <div className="panel-loading">
        <Spin />
      </div>
    ),
  }
);

/**
 * Sentinel for the "不限" option of the radio groups. antd treats `undefined`
 * as "nothing selected" (no radio highlighted), so an explicit empty-string
 * value is used and mapped back to `undefined` when building the filter.
 */
const ANY = "" as const;

/** Phase 5 hardcodes the status vocabulary; stock_list only carries these three. */
const STATUS_OPTIONS = [
  { value: "在市", label: "在市" },
  { value: "退市", label: "退市" },
  { value: "暂停上市", label: "暂停上市" },
];

const MARKET_OPTIONS = [
  { value: ANY, label: "不限" },
  { value: "SH", label: "SH" },
  { value: "SZ", label: "SZ" },
  { value: "BJ", label: "BJ" },
];

const IS_ST_OPTIONS = [
  { value: ANY, label: "不限" },
  { value: 0, label: "正常股" },
  { value: 1, label: "ST" },
];

const DEFAULT_SORT: SortSpec = { field: "code", dir: "ASC" };
const DEFAULT_PAGE_SIZE = 20;

/** Mirrors `SORT_FIELDS` in the run route — used to validate sort read back from the URL. */
const SORT_FIELDS = [
  "code",
  "last_close",
  "last_pe",
  "last_pb",
  "last_turn",
  "avg_volume",
  "change_pct_20d",
] as const;

function isSortField(v: string): v is SortSpec["field"] {
  return (SORT_FIELDS as readonly string[]).includes(v);
}

/** Range-valued filter keys, shared by the URL codec and the form mapper. */
const RANGE_FIELDS = [
  "lastClose",
  "lastPe",
  "lastPb",
  "lastTurn",
  "avgVolumeN",
  "changePctN",
] as const;
type RangeFieldName = (typeof RANGE_FIELDS)[number];

const PRESET_KEY = "stock_screener_presets";
const MAX_PRESETS = 10;

/**
 * A range slot as antd stores it. Form.Item paths like `["lastClose", 0]` build
 * the array for us, so an untouched side comes back as `undefined` (and
 * serialises to `null` over JSON, which the API maps back to "no constraint").
 */
type RangeValue = (number | null | undefined)[];

interface FormValues {
  market?: string;
  industries?: string[];
  status?: string;
  nameSearch?: string;
  isSt?: string | number;
  lastClose?: RangeValue;
  lastPe?: RangeValue;
  lastPb?: RangeValue;
  lastTurn?: RangeValue;
  avgVolumeN?: RangeValue;
  changePctN?: RangeValue;
  excludeLimit?: boolean;
}

interface RunResult {
  total: number;
  items: ScreenRow[];
}

interface Preset {
  name: string;
  filter: ScreenFilter;
  sort: SortSpec;
  createdAt: string;
}

/**
 * Default form state. Mirrors the plan's default filter of `{ status: "在市" }`
 * — every other control sits on its "不限" value, so the first query on mount
 * is the plain in-market universe.
 */
const INITIAL_VALUES: FormValues = {
  market: ANY,
  isSt: ANY,
  status: "在市",
  excludeLimit: false,
};

/** Drop a range entirely when both bounds are blank, so the API skips it. */
function toRange(v: RangeValue | undefined): [number?, number?] | undefined {
  const lo = v?.[0];
  const hi = v?.[1];
  const min = typeof lo === "number" ? lo : undefined;
  const max = typeof hi === "number" ? hi : undefined;
  if (min === undefined && max === undefined) return undefined;
  return [min, max];
}

function buildFilter(v: FormValues): ScreenFilter {
  const filter: ScreenFilter = {};

  if (v.market === "SH" || v.market === "SZ" || v.market === "BJ") {
    filter.market = v.market;
  }
  if (v.industries && v.industries.length > 0) filter.industries = v.industries;
  if (v.status) filter.status = v.status;
  if (v.nameSearch && v.nameSearch.trim() !== "") filter.nameSearch = v.nameSearch.trim();
  if (v.isSt === 0 || v.isSt === 1) filter.isSt = v.isSt;
  if (v.excludeLimit) filter.excludeLimit = true;

  for (const key of RANGE_FIELDS) {
    const range = toRange(v[key]);
    if (range) filter[key] = range;
  }

  return filter;
}

/**
 * Inverse of `buildFilter`. Every key is set explicitly (blank ranges become
 * `[null, null]`) so `setFieldsValue` fully overwrites the previous state
 * instead of leaving stale inputs behind when restoring a URL or a preset.
 */
function filterToForm(filter: ScreenFilter): FormValues {
  const values: FormValues = {
    market: filter.market ?? ANY,
    industries: filter.industries ?? [],
    status: filter.status ?? undefined,
    nameSearch: filter.nameSearch ?? "",
    isSt: filter.isSt ?? ANY,
    excludeLimit: filter.excludeLimit ?? false,
  };
  for (const key of RANGE_FIELDS) {
    const range = filter[key];
    values[key] = [range?.[0] ?? null, range?.[1] ?? null];
  }
  return values;
}

/* -------------------------------------------------------------------------- */
/* URL state codec                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Serialise screener state into query params. Defaults are omitted so a
 * pristine screener keeps a clean `/screener` URL. Ranges use `min~max` with
 * either side blank for unbounded; industries repeat as `ind=` so names
 * containing punctuation survive a round-trip.
 */
function encodeState(
  filter: ScreenFilter,
  sort: SortSpec,
  page: number,
  pageSize: number
): string {
  const p = new URLSearchParams();
  if (filter.market) p.set("market", filter.market);
  for (const i of filter.industries ?? []) p.append("ind", i);
  if (filter.status) p.set("status", filter.status);
  if (filter.nameSearch) p.set("name", filter.nameSearch);
  if (filter.isSt !== undefined) p.set("isSt", String(filter.isSt));
  if (filter.excludeLimit) p.set("excludeLimit", "1");
  for (const key of RANGE_FIELDS) {
    const r = filter[key];
    if (r) p.set(key, `${r[0] ?? ""}~${r[1] ?? ""}`);
  }
  if (sort.field !== DEFAULT_SORT.field || sort.dir !== DEFAULT_SORT.dir) {
    p.set("sort", sort.field);
    p.set("dir", sort.dir);
  }
  if (page !== 1) p.set("page", String(page));
  if (pageSize !== DEFAULT_PAGE_SIZE) p.set("pageSize", String(pageSize));
  return p.toString();
}

function decodeRange(raw: string | null): [number?, number?] | undefined {
  if (!raw) return undefined;
  const [loRaw, hiRaw] = raw.split("~");
  const num = (s: string | undefined): number | undefined => {
    if (s === undefined || s.trim() === "") return undefined;
    const n = Number(s);
    return Number.isFinite(n) ? n : undefined;
  };
  const lo = num(loRaw);
  const hi = num(hiRaw);
  if (lo === undefined && hi === undefined) return undefined;
  return [lo, hi];
}

function decodePositiveInt(raw: string | null, fallback: number): number {
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

/**
 * Parse screener state out of a query string. Anything malformed silently
 * falls back to the default — a hand-edited URL should degrade to a working
 * screener, not an error page.
 */
function decodeState(search: string): {
  filter: ScreenFilter;
  sort: SortSpec;
  page: number;
  pageSize: number;
  present: boolean;
} {
  const p = new URLSearchParams(search);
  const filter: ScreenFilter = {};

  const market = p.get("market");
  if (market === "SH" || market === "SZ" || market === "BJ") filter.market = market;

  const industries = p.getAll("ind").filter(i => i !== "");
  if (industries.length > 0) filter.industries = industries;

  const status = p.get("status");
  if (status) filter.status = status;

  const name = p.get("name");
  if (name && name.trim() !== "") filter.nameSearch = name.trim();

  const isSt = p.get("isSt");
  if (isSt === "0") filter.isSt = 0;
  if (isSt === "1") filter.isSt = 1;

  if (p.get("excludeLimit") === "1") filter.excludeLimit = true;

  for (const key of RANGE_FIELDS) {
    const r = decodeRange(p.get(key));
    if (r) filter[key] = r;
  }

  const sortField = p.get("sort");
  const sortDir = p.get("dir");
  const sort: SortSpec =
    sortField && isSortField(sortField) && (sortDir === "ASC" || sortDir === "DESC")
      ? { field: sortField, dir: sortDir }
      : { ...DEFAULT_SORT };

  return {
    filter,
    sort,
    page: decodePositiveInt(p.get("page"), 1),
    pageSize: Math.min(decodePositiveInt(p.get("pageSize"), DEFAULT_PAGE_SIZE), 100),
    // Distinguishes "landed on a shared URL" from "opened /screener fresh";
    // the latter should start from INITIAL_VALUES rather than an empty filter.
    present: Array.from(p.keys()).length > 0,
  };
}

/* -------------------------------------------------------------------------- */
/* localStorage presets                                                       */
/* -------------------------------------------------------------------------- */

function isPreset(v: unknown): v is Preset {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  if (typeof o.name !== "string" || o.name === "") return false;
  if (typeof o.filter !== "object" || o.filter === null) return false;
  const s = o.sort as Record<string, unknown> | undefined;
  if (typeof s !== "object" || s === null) return false;
  if (typeof s.field !== "string" || !isSortField(s.field)) return false;
  if (s.dir !== "ASC" && s.dir !== "DESC") return false;
  return true;
}

function loadPresets(): Preset[] {
  try {
    const raw = window.localStorage.getItem(PRESET_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isPreset).slice(0, MAX_PRESETS);
  } catch {
    // Corrupt or unavailable storage (private mode, quota) — presets are a
    // convenience, so degrade to "no presets" instead of breaking the page.
    return [];
  }
}

function writePresets(list: Preset[]): boolean {
  try {
    window.localStorage.setItem(PRESET_KEY, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

/* -------------------------------------------------------------------------- */
/* Rendering helpers                                                          */
/* -------------------------------------------------------------------------- */

function fmtNum(v: number | null, digits = 2): string {
  return v == null ? "-" : v.toFixed(digits);
}

function fmtInt(v: number | null): string {
  return v == null ? "-" : Math.round(v).toLocaleString("en-US");
}

/** A-share convention: red for up, green for down. 用全站色板变量，避免与其它页面出现两种“红/绿”。 */
function fmtPct(v: number | null) {
  if (v == null) return <span style={{ color: "var(--muted)" }}>-</span>;
  const color = v > 0 ? "var(--up)" : v < 0 ? "var(--down)" : undefined;
  return (
    <span style={{ color }}>
      {v > 0 ? "+" : ""}
      {v.toFixed(2)}%
    </span>
  );
}

/** Label + two `InputNumber`s sharing one array-valued form field. */
function RangeField({
  name,
  label,
  placeholder,
}: {
  name: RangeFieldName;
  label: string;
  placeholder?: string;
}) {
  return (
    <Form.Item label={label} extra={placeholder} style={{ marginBottom: 12 }}>
      <Space.Compact style={{ width: "100%" }}>
        <Form.Item name={[name, 0]} noStyle>
          <InputNumber placeholder="最小" style={{ width: "45%" }} aria-label={`${label}最小值`} />
        </Form.Item>
        <span
          style={{
            width: "10%",
            textAlign: "center",
            lineHeight: "32px",
            display: "inline-block",
          }}
        >
          -
        </span>
        <Form.Item name={[name, 1]} noStyle>
          <InputNumber placeholder="最大" style={{ width: "45%" }} aria-label={`${label}最大值`} />
        </Form.Item>
      </Space.Compact>
    </Form.Item>
  );
}

export function ScreenerPage() {
  return (
    <Tabs
      defaultActiveKey="tech"
      items={[
        {
          key: "tech",
          label: "技术选股",
          children: <TechnicalScreener />,
        },
        {
          key: "meihua",
          label: "梅花选股",
          children: <MeiHuaPage />,
        },
      ]}
    />
  );
}

export function TechnicalScreener() {
  const router = useRouter();
  const { message } = App.useApp();
  const [form] = Form.useForm<FormValues>();
  const [industries, setIndustries] = useState<string[]>([]);
  const [sort, setSort] = useState<SortSpec>(DEFAULT_SORT);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [results, setResults] = useState<RunResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [queryError, setQueryError] = useState<string | null>(null);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [selectedPreset, setSelectedPreset] = useState<string | undefined>();
  const [saveOpen, setSaveOpen] = useState(false);
  const [presetName, setPresetName] = useState("");

  /**
   * Monotonic request id. The screener fires a query on every sort/page click,
   * and DuckDB aggregates can take a second — without this guard a slow early
   * response could overwrite a fast later one.
   */
  const reqId = useRef(0);

  const runQuery = useCallback(
    async (
      filter: ScreenFilter,
      nextSort: SortSpec,
      nextPage: number,
      nextPageSize: number
    ) => {
      const id = ++reqId.current;
      setLoading(true);
      setQueryError(null);
      try {
        const r = await fetch("/api/screener/run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            filter,
            sort: nextSort,
            page: nextPage,
            pageSize: nextPageSize,
          }),
        });
        if (id !== reqId.current) return;
        if (!r.ok) {
          const e: { error?: string } = await r.json().catch(() => ({}));
          const detail = apiErrorMessage(e.error, httpStatusFallback(r.status, "选股查询"));
          setResults(null);
          setQueryError(detail);
          return;
        }
        const d: RunResult = await r.json();
        if (id !== reqId.current) return;
        setResults(d);
      } catch (err) {
        if (id !== reqId.current) return;
        console.error("screener query failed:", err);
        setResults(null);
        setQueryError(err instanceof Error ? err.message : "查询失败，请稍后重试");
      } finally {
        if (id === reqId.current) setLoading(false);
      }
    },
    []
  );

  /**
   * Single funnel for every state change: commit to React state, mirror into
   * the URL, then fetch. `history.replaceState` is used rather than
   * `router.replace` so a sort click does not trigger an RSC round-trip for a
   * purely client-side view change.
   */
  const apply = useCallback(
    (filter: ScreenFilter, nextSort: SortSpec, nextPage: number, nextPageSize: number) => {
      setSort(nextSort);
      setPage(nextPage);
      setPageSize(nextPageSize);
      const qs = encodeState(filter, nextSort, nextPage, nextPageSize);
      window.history.replaceState(
        null,
        "",
        qs ? `${window.location.pathname}?${qs}` : window.location.pathname
      );
      void runQuery(filter, nextSort, nextPage, nextPageSize);
    },
    [runQuery]
  );

  // Facets drive the industry multi-select.
  useEffect(() => {
    let cancelled = false;
    fetch("/api/screener/facets")
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: { industries?: string[] }) => {
        if (!cancelled) setIndustries(d.industries ?? []);
      })
      .catch(() => {
        if (!cancelled) message.error("加载行业列表失败");
      });
    return () => {
      cancelled = true;
    };
  }, [message]);

  // Restore state from the URL (if any) and run the first query. Runs once —
  // afterwards the URL is written by `apply`, never read back.
  const bootstrapped = useRef(false);
  useEffect(() => {
    if (bootstrapped.current) return;
    bootstrapped.current = true;

    setPresets(loadPresets());

    const decoded = decodeState(window.location.search);
    if (decoded.present) {
      form.setFieldsValue(filterToForm(decoded.filter));
      apply(decoded.filter, decoded.sort, decoded.page, decoded.pageSize);
    } else {
      apply(buildFilter(INITIAL_VALUES), DEFAULT_SORT, 1, DEFAULT_PAGE_SIZE);
    }
  }, [form, apply]);

  const onSearch = () => {
    apply(buildFilter(form.getFieldsValue()), sort, 1, pageSize);
  };

  const onReset = () => {
    form.resetFields();
    setSelectedPreset(undefined);
    apply(buildFilter(INITIAL_VALUES), DEFAULT_SORT, 1, DEFAULT_PAGE_SIZE);
  };

  const onTableChange: NonNullable<TableProps<ScreenRow>["onChange"]> = (
    pagination,
    _filters,
    sorter
  ) => {
    const s = Array.isArray(sorter) ? sorter[0] : sorter;
    let nextSort = sort;
    if (s?.order) {
      const key = String(s.columnKey ?? "");
      if (isSortField(key)) {
        nextSort = { field: key, dir: s.order === "ascend" ? "ASC" : "DESC" };
      }
    } else if (s?.columnKey) {
      // Third click clears the sort — fall back to the deterministic default
      // so paging stays stable.
      nextSort = DEFAULT_SORT;
    }

    const sortChanged = nextSort.field !== sort.field || nextSort.dir !== sort.dir;
    const nextPageSize = pagination.pageSize ?? pageSize;
    const nextPage = sortChanged || nextPageSize !== pageSize ? 1 : pagination.current ?? 1;
    apply(buildFilter(form.getFieldsValue()), nextSort, nextPage, nextPageSize);
  };

  const onSavePreset = () => {
    const name = presetName.trim();
    if (name === "") {
      message.warning("请输入预设名称");
      return;
    }
    const filter = buildFilter(form.getFieldsValue());
    const next = presets.filter(p => p.name !== name);
    if (next.length >= MAX_PRESETS) {
      message.warning(`最多保存 ${MAX_PRESETS} 条预设，请先删除部分预设`);
      return;
    }
    next.push({ name, filter, sort, createdAt: new Date().toISOString() });
    if (!writePresets(next)) {
      message.error("保存预设失败（浏览器存储不可用）");
      return;
    }
    setPresets(next);
    setSelectedPreset(name);
    setSaveOpen(false);
    setPresetName("");
    message.success(`预设「${name}」已保存`);
  };

  const onLoadPreset = (name: string) => {
    const preset = presets.find(p => p.name === name);
    if (!preset) return;
    setSelectedPreset(name);
    form.setFieldsValue(filterToForm(preset.filter));
    apply(preset.filter, preset.sort, 1, pageSize);
  };

  const onDeletePreset = () => {
    if (!selectedPreset) return;
    const next = presets.filter(p => p.name !== selectedPreset);
    if (!writePresets(next)) {
      message.error("删除预设失败（浏览器存储不可用）");
      return;
    }
    setPresets(next);
    setSelectedPreset(undefined);
    message.success("预设已删除");
  };

  const sortOrderOf = (field: SortSpec["field"]) =>
    sort.field === field ? (sort.dir === "ASC" ? "ascend" : "descend") : null;

  const columns: TableProps<ScreenRow>["columns"] = [
    {
      title: "代码",
      dataIndex: "code",
      key: "code",
      width: 90,
      fixed: "left",
      sorter: true,
      sortOrder: sortOrderOf("code"),
      render: (code: string) => (
        <Link href={`/data/${encodeURIComponent(code)}`} onClick={(e) => e.stopPropagation()}>
          {code}
        </Link>
      ),
    },
    { title: "名称", dataIndex: "name", key: "name", width: 110 },
    { title: "市场", dataIndex: "market", key: "market", width: 70 },
    {
      title: "行业",
      dataIndex: "industry",
      key: "industry",
      width: 120,
      render: (v: string | null) => v ?? "-",
    },
    {
      title: "最新收盘",
      dataIndex: "last_close",
      key: "last_close",
      width: 100,
      align: "right",
      sorter: true,
      sortOrder: sortOrderOf("last_close"),
      render: (v: number | null) => fmtNum(v),
    },
    {
      title: "最新 PE",
      dataIndex: "last_pe",
      key: "last_pe",
      width: 100,
      align: "right",
      sorter: true,
      sortOrder: sortOrderOf("last_pe"),
      render: (v: number | null) => fmtNum(v),
    },
    {
      title: "最新 PB",
      dataIndex: "last_pb",
      key: "last_pb",
      width: 100,
      align: "right",
      sorter: true,
      sortOrder: sortOrderOf("last_pb"),
      render: (v: number | null) => fmtNum(v),
    },
    {
      title: "换手率(%)",
      dataIndex: "last_turn",
      key: "last_turn",
      width: 100,
      align: "right",
      sorter: true,
      sortOrder: sortOrderOf("last_turn"),
      render: (v: number | null) => fmtNum(v),
    },
    {
      title: "20 日均量(股)",
      dataIndex: "avg_volume",
      key: "avg_volume",
      width: 120,
      align: "right",
      sorter: true,
      sortOrder: sortOrderOf("avg_volume"),
      render: (v: number | null) => fmtInt(v),
    },
    {
      title: "20 日涨跌(%)",
      dataIndex: "change_pct_20d",
      key: "change_pct_20d",
      width: 110,
      align: "right",
      sorter: true,
      sortOrder: sortOrderOf("change_pct_20d"),
      render: (v: number | null) => fmtPct(v),
    },
    {
      title: "ST",
      dataIndex: "is_st",
      key: "is_st",
      width: 70,
      render: (v: number | null) =>
        v === 1 ? <Tag color="red">ST</Tag> : <Tag color="default">正常</Tag>,
    },
  ];

  return (
    <div className="page-stack">
      <div className="page-head">
        <div>
          <h1 className="page-title">技术选股器</h1>
          <p className="page-subtitle">按市场、行业、估值与技术指标组合筛选全市场标的</p>
        </div>
        {results ? (
          <div className="page-head-actions">
            <span className="date-chip">共 {results.total.toLocaleString("zh-CN")} 只标的</span>
          </div>
        ) : null}
      </div>

      <Row gutter={16}>
        <Col xs={24} md={8}>
          <Form form={form} layout="vertical" initialValues={INITIAL_VALUES} onFinish={onSearch}>
            <Space direction="vertical" style={{ width: "100%" }} size="middle">
              <Card title="静态维度" size="small">
                <Form.Item name="market" label="市场" style={{ marginBottom: 12 }}>
                  <Radio.Group options={MARKET_OPTIONS} optionType="button" />
                </Form.Item>
                <Form.Item name="industries" label="行业" style={{ marginBottom: 12 }}>
                  <Select
                    mode="multiple"
                    allowClear
                    placeholder="不限"
                    maxTagCount="responsive"
                    options={industries.map(i => ({ value: i, label: i }))}
                  />
                </Form.Item>
                <Form.Item name="status" label="状态" style={{ marginBottom: 12 }}>
                  <Select allowClear placeholder="不限" options={STATUS_OPTIONS} />
                </Form.Item>
                <Form.Item name="nameSearch" label="名称" style={{ marginBottom: 12 }}>
                  <Input allowClear placeholder="股票名称模糊匹配" />
                </Form.Item>
                <Form.Item name="isSt" label="ST 标记" style={{ marginBottom: 0 }}>
                  <Radio.Group options={IS_ST_OPTIONS} optionType="button" />
                </Form.Item>
              </Card>

              <Card title="行情快照" size="small">
                <RangeField name="lastClose" label="最新价" />
                <RangeField name="lastPe" label="市盈率" placeholder="TTM, 排除负值" />
                <RangeField name="lastPb" label="市净率" />
                <RangeField name="lastTurn" label="换手率" placeholder="换手率 %" />
              </Card>

              <Card title="技术指标" size="small">
                <RangeField name="avgVolumeN" label="均量" placeholder="20 日均量（股）" />
                <RangeField name="changePctN" label="涨跌幅" placeholder="20 日涨跌 %，如 5 表示 +5%" />
                <Form.Item
                  name="excludeLimit"
                  label="排除一字板"
                  valuePropName="checked"
                  style={{ marginBottom: 0 }}
                >
                  <Switch />
                </Form.Item>
              </Card>

              <Space wrap>
                <Button type="primary" htmlType="submit" loading={loading}>
                  查询
                </Button>
                <Button onClick={onReset} disabled={loading}>重置</Button>
                <Button onClick={() => setSaveOpen(true)}>保存预设</Button>
                <Select
                  placeholder="加载预设"
                  style={{ width: 150 }}
                  value={selectedPreset}
                  onSelect={onLoadPreset}
                  notFoundContent="暂无预设"
                  options={presets.map(p => ({ value: p.name, label: p.name }))}
                  aria-label="加载预设"
                />
                <Popconfirm
                  title="删除该预设？"
                  onConfirm={onDeletePreset}
                  disabled={!selectedPreset}
                >
                  <Button danger disabled={!selectedPreset}>
                    删除预设
                  </Button>
                </Popconfirm>
              </Space>
            </Space>
          </Form>
        </Col>

        <Col xs={24} md={16}>
          <Card
            title="选股结果"
            size="small"
            extra={results ? <Tag color="blue">共 {results.total} 条</Tag> : null}
          >
            {queryError ? (
              <Alert
                type="error"
                showIcon
                message="选股查询失败"
                description={queryError}
                style={{ marginBottom: 12 }}
                action={
                  <Button size="small" loading={loading} onClick={onSearch}>
                    重试
                  </Button>
                }
              />
            ) : null}
            <Table<ScreenRow>
              rowKey="code"
              size="small"
              loading={loading}
              columns={columns}
              dataSource={results?.items ?? []}
              onChange={onTableChange}
              scroll={{ x: 1100 }}
              onRow={record => ({
                onClick: () => router.push(`/data/${encodeURIComponent(record.code)}`),
                style: { cursor: "pointer" },
              })}
              locale={{ emptyText: queryError ? "查询失败，请重试" : "暂无符合条件的股票" }}
              pagination={{
                current: page,
                pageSize,
                total: results?.total ?? 0,
                showSizeChanger: true,
                pageSizeOptions: ["20", "50", "100"],
                showTotal: t => `共 ${t} 条`,
              }}
            />
          </Card>
        </Col>
      </Row>

      <Modal
        title="保存预设"
        open={saveOpen}
        onOk={onSavePreset}
        onCancel={() => setSaveOpen(false)}
        okText="保存"
        cancelText="取消"
        okButtonProps={{ disabled: !presetName.trim() }}
      >
        <Input
          placeholder="预设名称，如「低 PE 蓝筹」"
          value={presetName}
          onChange={e => setPresetName(e.target.value)}
          onPressEnter={onSavePreset}
          maxLength={30}
        />
        <div style={{ marginTop: 8, color: "var(--muted)", fontSize: 12 }}>
          已保存 {presets.length} / {MAX_PRESETS} 条；同名预设会被覆盖。
        </div>
      </Modal>
    </div>
  );
}
