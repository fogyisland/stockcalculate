"use client";
import { useEffect, useMemo, useState } from "react";
import { Card, Col, Input, Row, Space, Statistic, Table, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";

interface FactorCatalogRow {
  factorName: string;
  dimension: string;
  description: string | null;
  enabled: number;
  createdAt: string;
}

interface FactorResponse {
  factors: FactorCatalogRow[];
  count: number;
}

const DIMENSION_LABEL: Record<string, string> = {
  sentiment: "情绪",
  technical: "技术",
  capital: "资金",
  external: "外部",
  a_share_specific: "A 股特定",
};

const DIMENSION_COLOR: Record<string, string> = {
  sentiment: "magenta",
  technical: "blue",
  capital: "gold",
  external: "purple",
  a_share_specific: "cyan",
};

export function FactorCatalogPage() {
  const [rows, setRows] = useState<FactorCatalogRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    void (async () => {
      setLoading(true);
      try {
        const r = await fetch("/api/admin/factors");
        if (!r.ok) {
          const e = (await r.json().catch(() => ({}))) as { error?: string };
          setError(e.error ?? `HTTP ${r.status}`);
          return;
        }
        const d = (await r.json()) as FactorResponse;
        setRows(d.factors ?? []);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const filtered = useMemo(() => {
    if (!query.trim()) return rows;
    const q = query.toLowerCase();
    return rows.filter(
      (r) =>
        r.factorName.toLowerCase().includes(q) ||
        r.dimension.toLowerCase().includes(q) ||
        (r.description ?? "").toLowerCase().includes(q)
    );
  }, [rows, query]);

  const dimCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const r of rows) {
      counts[r.dimension] = (counts[r.dimension] ?? 0) + 1;
    }
    return counts;
  }, [rows]);

  const columns: ColumnsType<FactorCatalogRow> = [
    { title: "因子名", dataIndex: "factorName", width: 220 },
    {
      title: "维度",
      dataIndex: "dimension",
      width: 120,
      render: (d: string) => (
        <Tag color={DIMENSION_COLOR[d] ?? "default"}>
          {DIMENSION_LABEL[d] ?? d}
        </Tag>
      ),
    },
    {
      title: "启用",
      dataIndex: "enabled",
      width: 80,
      render: (e: number) => (
        <Tag color={e === 1 ? "green" : "default"}>
          {e === 1 ? "是" : "否"}
        </Tag>
      ),
    },
    {
      title: "描述",
      dataIndex: "description",
      render: (d: string | null) => d ?? "—",
    },
  ];

  return (
    <Space direction="vertical" style={{ width: "100%" }} size="middle">
      <Space style={{ justifyContent: "space-between", width: "100%" }}>
        <Typography.Title level={3} style={{ margin: 0 }}>
          因子库
        </Typography.Title>
        <Input.Search
          placeholder="按名称/维度/描述筛选"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{ width: 280 }}
          allowClear
        />
      </Space>

      {error && <Typography.Text type="danger">加载失败: {error}</Typography.Text>}

      <Row gutter={12}>
        <Col span={6}>
          <Card size="small">
            <Statistic title="总因子数" value={rows.length} suffix="个" />
          </Card>
        </Col>
        {Object.entries(dimCounts).map(([dim, n]) => (
          <Col span={3} key={dim}>
            <Card size="small">
              <Statistic
                title={DIMENSION_LABEL[dim] ?? dim}
                value={n}
              />
            </Card>
          </Col>
        ))}
      </Row>

      <Card size="small" title={`因子目录 (${filtered.length})`}>
        <Table
          rowKey="factorName"
          dataSource={filtered}
          columns={columns}
          loading={loading}
          pagination={false}
          size="small"
        />
      </Card>
    </Space>
  );
}
