"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  Alert,
  App,
  Button,
  Card,
  Col,
  Descriptions,
  Empty,
  Input,
  Row,
  Skeleton,
  Space,
  Table,
  Tag,
  Typography,
} from "antd";
import type { TableProps } from "antd";
import { HexagramSvg } from "@/components/HexagramSvg";
import { apiErrorMessage, httpStatusFallback } from "@/lib/ui-errors";

/* Types — mirror the POST /api/screener/meihua response shape. */

type Element = "金" | "木" | "水" | "火" | "土";

interface HexBlock {
  order: number;
  name: string;
  lines: number[];
  upperTrigram: number;
  lowerTrigram: number;
  palace: string;
  element: Element;
  judgment: string;
}

interface TiYongBlock {
  ti: { side: "上卦" | "下卦"; trigram: number; element: Element };
  yong: { side: "上卦" | "下卦"; trigram: number; element: Element };
  relation: "体克用" | "用克体" | "体生用" | "用生体" | "体用比和";
  xiYong: Element;
}

interface StockRow {
  code: string;
  name: string;
  market: string;
  last_close: number | null;
}

interface Candidate {
  industry: string;
  element: Element;
  score: number;
  stockTotal: number;
  stocks: StockRow[];
}

interface MeiHuaResponse {
  hexagrams: {
    ben: HexBlock;
    hu: HexBlock;
    bian: HexBlock;
    cuo: HexBlock;
    zong: HexBlock;
  };
  tiYong: TiYongBlock;
  candidates: Candidate[];
  meta: {
    charCount: number;
    firstCharStroke: number;
    currentShiChen: string;
    currentShiChenNum: number;
    movingLine: number;
  };
}

interface ApiError {
  error: string;
}

const HEXAGRAM_LABELS: Array<{ key: keyof MeiHuaResponse["hexagrams"]; label: string }> = [
  { key: "ben", label: "本卦" },
  { key: "hu", label: "互卦" },
  { key: "bian", label: "变卦" },
  { key: "cuo", label: "错卦" },
  { key: "zong", label: "综卦" },
];

const ELEMENT_COLOR: Record<Element, string> = {
  金: "gold",
  木: "green",
  水: "blue",
  火: "red",
  土: "orange",
};

const DEBOUNCE_MS = 800;

export function MeiHuaPage() {
  const { message } = App.useApp();
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<MeiHuaResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const debounceRef = useRef<number | null>(null);
  const reqIdRef = useRef(0);
  const composingRef = useRef(false);

  // Cancel any pending debounce on unmount so we don't fire after the page is gone.
  useEffect(() => {
    const seqRef = reqIdRef;
    return () => {
      if (debounceRef.current !== null) window.clearTimeout(debounceRef.current);
      seqRef.current += 1;
    };
  }, []);

  const fetchResult = async (input: string) => {
    if (input.trim() === "") {
      reqIdRef.current += 1; // invalidate any in-flight request
      setResult(null);
      setError(null);
      setLoading(false);
      return;
    }
    const id = ++reqIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const r = await fetch("/api/screener/meihua", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: input }),
      });
      if (id !== reqIdRef.current) return;
      if (!r.ok) {
        const body: ApiError | undefined = await r.json().catch(() => undefined);
        const msg = apiErrorMessage(body?.error, httpStatusFallback(r.status, "梅花易数起卦"));
        setResult(null);
        setError(msg);
        message.error(msg);
        return;
      }
      const data: MeiHuaResponse = await r.json();
      if (id !== reqIdRef.current) return;
      setResult(data);
    } catch (e) {
      if (id !== reqIdRef.current) return;
      const msg = e instanceof Error ? e.message : "请求失败";
      setResult(null);
      setError(msg);
      message.error(msg);
    } finally {
      if (id === reqIdRef.current) setLoading(false);
    }
  };

  const scheduleFetch = (value: string) => {
    if (debounceRef.current !== null) window.clearTimeout(debounceRef.current);
    debounceRef.current = window.setTimeout(() => {
      debounceRef.current = null;
      if (!composingRef.current) void fetchResult(value);
    }, DEBOUNCE_MS);
  };

  const onTextChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const value = e.target.value;
    setText(value);
    if (value.trim() === "") {
      if (debounceRef.current !== null) {
        window.clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
      reqIdRef.current += 1;
      setResult(null);
      setError(null);
      setLoading(false);
      return;
    }
    if (composingRef.current) return;
    scheduleFetch(value);
  };

  const onManualDivine = () => {
    if (debounceRef.current !== null) {
      window.clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    void fetchResult(text);
  };

  const stockColumns: TableProps<StockRow>["columns"] = [
    {
      title: "代码",
      dataIndex: "code",
      key: "code",
      width: 100,
      render: (code: string) => (
        <Link href={`/data/${code}`} prefetch={false}>
          {code}
        </Link>
      ),
    },
    { title: "名称", dataIndex: "name", key: "name", width: 140 },
    { title: "市场", dataIndex: "market", key: "market", width: 80 },
    {
      title: "最新收盘",
      dataIndex: "last_close",
      key: "last_close",
      width: 110,
      align: "right",
      render: (v: number | null) => (v == null ? "-" : v.toFixed(2)),
    },
  ];

  const industryColumns: TableProps<Candidate>["columns"] = [
    { title: "行业", dataIndex: "industry", key: "industry", width: 160 },
    {
      title: "五行",
      dataIndex: "element",
      key: "element",
      width: 80,
      render: (el: Element) => <Tag color={ELEMENT_COLOR[el]}>{el}</Tag>,
    },
    {
      title: "得分",
      dataIndex: "score",
      key: "score",
      width: 80,
      align: "right",
      render: (v: number) => <strong>{v}</strong>,
    },
    {
      title: "股票数",
      key: "stockCount",
      width: 90,
      align: "right",
      render: (_v, record) => record.stockTotal,
    },
  ];

  return (
    <Space direction="vertical" style={{ width: "100%" }} size="middle">
      <Typography.Title level={3} style={{ margin: 0 }}>
        梅花易数选股
      </Typography.Title>

      <Card size="small">
        <Input.TextArea
          rows={4}
          placeholder="在此输入占问文本（梅花易数字占法）。输入停止 800ms 后自动起卦；亦可点击「起卦」按钮立即起卦。"
          value={text}
          onChange={onTextChange}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={(e) => {
            composingRef.current = false;
            const value = e.currentTarget.value;
            if (value.trim() !== "") scheduleFetch(value);
          }}
          maxLength={500}
          showCount
          aria-label="占问文本"
        />
        <div style={{ marginTop: 12 }}>
          <Button type="primary" onClick={onManualDivine} loading={loading} disabled={text.trim() === ""}>
            起卦
          </Button>
          <Typography.Text type="secondary" style={{ marginLeft: 12 }}>
            起卦三要素：上卦=字数、下卦=首字笔画、动爻=时辰序数+字数+笔画
          </Typography.Text>
        </div>
      </Card>

      {error ? (
        <Alert
          type="error"
          message={error}
          showIcon
          action={
            <Button size="small" onClick={onManualDivine} disabled={text.trim() === ""}>
              重试
            </Button>
          }
        />
      ) : null}

      {loading && !result ? (
        <Card size="small">
          <Skeleton active paragraph={{ rows: 4 }} />
        </Card>
      ) : null}

      {result ? (
        <>
          <Card
            size="small"
            title="五种卦象"
            extra={
              <Typography.Text type="secondary">
                动爻：第 <strong style={{ color: "#cf1322" }}>{result.meta.movingLine}</strong> 爻
                · 当前时辰 {result.meta.currentShiChen}（{result.meta.currentShiChenNum}）
              </Typography.Text>
            }
          >
            <Row gutter={[12, 12]}>
              {HEXAGRAM_LABELS.map(({ key, label }) => {
                const hex = result.hexagrams[key];
                return (
                  <Col xs={12} sm={8} md={6} lg={4} key={key}>
                    <Card size="small" style={{ height: "100%" }}>
                      <Space direction="vertical" align="center" style={{ width: "100%" }}>
                        <Typography.Text strong>{label}</Typography.Text>
                        <HexagramSvg lines={hex.lines} moving={result.meta.movingLine} width={60} height={90} />
                        <Typography.Title level={5} style={{ margin: 0 }}>
                          {hex.name}
                        </Typography.Title>
                        <Tag color={ELEMENT_COLOR[hex.element]}>{hex.element}</Tag>
                        <Typography.Text type="secondary" style={{ fontSize: 12, textAlign: "center" }}>
                          {hex.judgment}
                        </Typography.Text>
                      </Space>
                    </Card>
                  </Col>
                );
              })}
            </Row>
          </Card>

          <Card size="small" title="体用关系">
            <Descriptions column={{ xs: 1, sm: 2, md: 3 }} size="small" bordered>
              <Descriptions.Item label="体卦">
                {result.tiYong.ti.side}（{result.tiYong.ti.element}）
              </Descriptions.Item>
              <Descriptions.Item label="用卦">
                {result.tiYong.yong.side}（{result.tiYong.yong.element}）
              </Descriptions.Item>
              <Descriptions.Item label="五行关系">{result.tiYong.relation}</Descriptions.Item>
              <Descriptions.Item label="喜用神五行" span={3}>
                <Tag color={ELEMENT_COLOR[result.tiYong.xiYong]}>{result.tiYong.xiYong}</Tag>
                <Typography.Text type="secondary" style={{ marginLeft: 8 }}>
                  吉方行业应取此五行或其相生者
                </Typography.Text>
              </Descriptions.Item>
            </Descriptions>
          </Card>

          <Card
            size="small"
            title={`吉方行业（${result.candidates.length}）`}
            extra={
              <Typography.Text type="secondary">
                按行业匹配度排序，点击行展开股票列表
              </Typography.Text>
            }
          >
            {result.candidates.length === 0 ? (
              <Empty description="暂无匹配行业（score ≥ 3）" />
            ) : (
              <Table<Candidate>
                rowKey="industry"
                size="small"
                columns={industryColumns}
                dataSource={result.candidates}
                expandable={{
                  expandedRowRender: (record) => (
                    <Table<StockRow>
                      rowKey="code"
                      size="small"
                      columns={stockColumns}
                      dataSource={record.stocks}
                      pagination={false}
                      scroll={{ x: 420 }}
                      showHeader
                    />
                  ),
                  rowExpandable: (record) => record.stocks.length > 0,
                }}
                pagination={{ pageSize: 10, showSizeChanger: false }}
                scroll={{ x: 520 }}
              />
            )}
          </Card>

          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            元数据：{result.meta.charCount} 字 · 首字 {result.meta.firstCharStroke} 画
          </Typography.Text>
        </>
      ) : null}
    </Space>
  );
}
