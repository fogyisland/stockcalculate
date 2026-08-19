"use client";
import { useEffect, useState } from "react";
import { Card, Col, Row, Statistic, Spin, Alert, message } from "antd";
import { useRouter } from "next/navigation";
import FactorIcSeriesChart from "@/components/(dashboard)/FactorIcSeriesChart";
import FactorDecileChart from "@/components/(dashboard)/FactorDecileChart";
import FactorCoverageChart from "@/components/(dashboard)/FactorCoverageChart";
import RawValuesDistribution from "@/components/(dashboard)/RawValuesDistribution";
import type { FactorDetailResponse } from "@/lib/factor-analysis-types";

export default function FactorDetailPage({ factorName }: { factorName: string }) {
  const router = useRouter();
  const [data, setData] = useState<FactorDetailResponse | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setData(null);
    setErr(null);
    const url = `/api/admin/factors/${encodeURIComponent(factorName)}?endDate=&lookback=252`;
    fetch(url)
      .then(async (r) => {
        if (!r.ok) {
          const e = await r.json().catch(() => ({}));
          setErr(e?.error?.message ?? `HTTP ${r.status}`);
          return;
        }
        setData(await r.json());
      })
      .catch((e) => setErr((e as Error).message));
  }, [factorName]);

  if (err) return <Alert type="error" message={`加载失败：${err}`} style={{ margin: 24 }} />;
  if (!data) return <Spin style={{ display: "block", margin: 48 }} />;

  const icMean = data.icSeries.length
  ? data.icSeries.reduce((s, p) => s + (p.ic ?? 0), 0) / data.icSeries.length
  : 0;

  return (
    <div style={{ padding: 24 }}>
      <button onClick={() => router.back()} style={{ marginBottom: 16 }}>← 返回</button>
      <h2 style={{ marginTop: 0 }}>{data.factorName}</h2>
      <p style={{ color: "#666" }}>
        <b>{data.dimension}</b>
        {data.formula && <> · <code>{data.formula}</code></>}
      </p>

      <Row gutter={16} style={{ marginBottom: 16 }}>
        <Col span={4}><Card><Statistic title="IC mean" value={icMean} precision={4} valueStyle={{ color: icMean >= 0 ? "#cf1322" : "#389e0d" }} /></Card></Col>
        <Col span={4}><Card><Statistic title="IC std (avg)" value={0} precision={4} valueStyle={{ color: "#999" }} /></Card></Col>
        <Col span={4}><Card><Statistic title="nDays" value={data.icSeries.length} /></Card></Col>
        <Col span={6}><Card><Statistic title="Long-Short cumRet" value={data.longShortCumRet} precision={4} valueStyle={{ color: data.longShortCumRet >= 0 ? "#cf1322" : "#389e0d" }} /></Card></Col>
        <Col span={6}><Card><Statistic title="Coverage avg" value={data.coverage.avgPct} precision={3} suffix="%" /></Card></Col>
      </Row>

      <Card title="Daily IC time series" style={{ marginBottom: 16 }}>
        <FactorIcSeriesChart series={data.icSeries} />
      </Card>
      <Card title="Decile returns" style={{ marginBottom: 16 }}>
        <FactorDecileChart deciles={data.deciles} longShortCumRet={data.longShortCumRet} />
      </Card>
      <Card title="Coverage (avg % populated)" style={{ marginBottom: 16 }}>
        <FactorCoverageChart coverage={{ [data.factorName]: data.coverage }} factorOrder={[data.factorName]} />
      </Card>
      <Card title="Raw values distribution">
        <RawValuesDistribution factorName={data.factorName} />
      </Card>
    </div>
  );
}