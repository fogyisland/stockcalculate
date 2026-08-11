"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Table, Input, Select, Space, Card } from "antd";
import type { TableProps } from "antd";

interface Stock {
  code: string;
  name: string;
  market: "SH" | "SZ" | "BJ";
  industry: string | null;
  list_date: string;
  status: string;
}

export function DataListPage() {
  const router = useRouter();
  const [items, setItems] = useState<Stock[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [market, setMarket] = useState<string | undefined>();
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const params = new URLSearchParams({
      page: String(page),
      pageSize: String(pageSize)
    });
    if (market) params.set("market", market);
    if (q) params.set("q", q);
    fetch(`/api/stocks?${params}`)
      .then(r => r.json())
      .then(data => {
        if (cancelled) return;
        setItems(data.items || []);
        setTotal(data.total || 0);
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [page, pageSize, market, q]);

  const columns: TableProps<Stock>["columns"] = [
    { title: "代码", dataIndex: "code", width: 100 },
    { title: "名称", dataIndex: "name", width: 150 },
    { title: "市场", dataIndex: "market", width: 80 },
    { title: "行业", dataIndex: "industry", width: 150, render: v => v ?? "-" },
    { title: "上市日期", dataIndex: "list_date", width: 120 },
    { title: "状态", dataIndex: "status", width: 80 }
  ];

  return (
    <Card title="股票列表" extra={
      <Space>
        <Select
          allowClear
          placeholder="市场"
          style={{ width: 120 }}
          value={market}
          onChange={v => { setMarket(v); setPage(1); }}
          options={[
            { value: "SH", label: "上交所" },
            { value: "SZ", label: "深交所" },
            { value: "BJ", label: "北交所" }
          ]}
        />
        <Input.Search
          placeholder="代码或名称"
          allowClear
          style={{ width: 200 }}
          onSearch={v => { setQ(v); setPage(1); }}
        />
      </Space>
    }>
      <Table<Stock>
        rowKey="code"
        loading={loading}
        columns={columns}
        dataSource={items}
        onRow={record => ({
          onClick: () => router.push(`/data/${record.code}`)
        })}
        pagination={{
          current: page,
          pageSize,
          total,
          showSizeChanger: true,
          showTotal: t => `共 ${t} 条`,
          onChange: (p, ps) => { setPage(p); setPageSize(ps); }
        }}
      />
    </Card>
  );
}
