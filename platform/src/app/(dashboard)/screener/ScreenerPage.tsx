"use client";
import { useCallback, useEffect, useState } from "react";
import {
  Button,
  Card,
  Col,
  Empty,
  Form,
  Input,
  InputNumber,
  Radio,
  Row,
  Select,
  Space,
  Switch,
  Tag,
  Typography,
  message,
} from "antd";
import type { ScreenFilter, ScreenRow, SortSpec } from "@/lib/data-service";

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

const INITIAL_VALUES: FormValues = {
  market: ANY,
  isSt: ANY,
  excludeLimit: true,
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

  const lastClose = toRange(v.lastClose);
  if (lastClose) filter.lastClose = lastClose;
  const lastPe = toRange(v.lastPe);
  if (lastPe) filter.lastPe = lastPe;
  const lastPb = toRange(v.lastPb);
  if (lastPb) filter.lastPb = lastPb;
  const lastTurn = toRange(v.lastTurn);
  if (lastTurn) filter.lastTurn = lastTurn;
  const avgVolumeN = toRange(v.avgVolumeN);
  if (avgVolumeN) filter.avgVolumeN = avgVolumeN;
  const changePctN = toRange(v.changePctN);
  if (changePctN) filter.changePctN = changePctN;

  return filter;
}

/** Label + two `InputNumber`s sharing one array-valued form field. */
function RangeField({
  name,
  label,
  placeholder,
}: {
  name: keyof FormValues;
  label: string;
  placeholder?: string;
}) {
  return (
    <Form.Item label={label} extra={placeholder} style={{ marginBottom: 12 }}>
      <Space.Compact style={{ width: "100%" }}>
        <Form.Item name={[name, 0]} noStyle>
          <InputNumber placeholder="最小" style={{ width: "45%" }} />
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
          <InputNumber placeholder="最大" style={{ width: "45%" }} />
        </Form.Item>
      </Space.Compact>
    </Form.Item>
  );
}

export function ScreenerPage() {
  const [form] = Form.useForm<FormValues>();
  const [industries, setIndustries] = useState<string[]>([]);
  const [sort, setSort] = useState<SortSpec>(DEFAULT_SORT);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [results, setResults] = useState<RunResult | null>(null);
  const [loading, setLoading] = useState(false);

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
  }, []);

  const runQuery = useCallback(
    async (targetPage: number, targetPageSize: number) => {
      setLoading(true);
      try {
        const filter = buildFilter(form.getFieldsValue());
        const r = await fetch("/api/screener/run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filter, sort, page: targetPage, pageSize: targetPageSize }),
        });
        if (!r.ok) {
          const e: { error?: string } = await r.json().catch(() => ({}));
          message.error(`查询失败: ${e.error ?? r.status}`);
          return;
        }
        const d: RunResult = await r.json();
        setResults(d);
      } catch (err) {
        message.error(err instanceof Error ? err.message : "查询失败");
      } finally {
        setLoading(false);
      }
    },
    [form, sort]
  );

  const onSearch = () => {
    setPage(1);
    void runQuery(1, pageSize);
  };

  const onReset = () => {
    form.resetFields();
    setSort(DEFAULT_SORT);
    setPage(1);
    setPageSize(20);
    setResults(null);
  };

  return (
    <Space direction="vertical" style={{ width: "100%" }} size="middle">
      <Typography.Title level={3} style={{ margin: 0 }}>
        技术选股器
      </Typography.Title>

      <Row gutter={16}>
        <Col xs={24} md={8}>
          <Form
            form={form}
            layout="vertical"
            initialValues={INITIAL_VALUES}
            onFinish={onSearch}
          >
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
                <RangeField name="avgVolumeN" label="均量" placeholder="20 日均量（手）" />
                <RangeField name="changePctN" label="涨跌幅" placeholder="20 日涨跌 %" />
                <Form.Item
                  name="excludeLimit"
                  label="排除一字板"
                  valuePropName="checked"
                  style={{ marginBottom: 0 }}
                >
                  <Switch />
                </Form.Item>
              </Card>

              <Space>
                <Button type="primary" htmlType="submit" loading={loading}>
                  查询
                </Button>
                <Button onClick={onReset}>重置</Button>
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
            {results ? (
              <pre style={{ maxHeight: 600, overflow: "auto", margin: 0, fontSize: 12 }}>
                {JSON.stringify(results, null, 2)}
              </pre>
            ) : (
              <Empty description="请设置条件后点击查询" />
            )}
            <div style={{ marginTop: 8, color: "#999", fontSize: 12 }}>
              第 {page} 页 / 每页 {pageSize} 条 · 排序 {sort.field} {sort.dir}
            </div>
          </Card>
        </Col>
      </Row>
    </Space>
  );
}
