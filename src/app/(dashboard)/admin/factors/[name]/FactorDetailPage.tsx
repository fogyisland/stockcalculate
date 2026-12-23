"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Card, Col, Row, Skeleton, Statistic } from "antd";
import Link from "next/link";
import FactorIcSeriesChart from "@/components/(dashboard)/FactorIcSeriesChart";
import FactorDecileChart from "@/components/(dashboard)/FactorDecileChart";
import FactorCoverageChart from "@/components/(dashboard)/FactorCoverageChart";
import RawValuesDistribution from "@/components/(dashboard)/RawValuesDistribution";
import type { FactorDetailResponse } from "@/lib/factor-analysis-types";
import { apiErrorMessage, httpStatusFallback } from "@/lib/ui-errors";

interface ErrorPayload {
  error?: string;
}

function computeIcStats(series: Array<{ ic: number | null }>): {
  mean: number | null;
  std: number | null;
  count: number;
} {
  const values = series
    .map((point) => point.ic)
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  if (values.length === 0) {
    return { mean: null, std: null, count: 0 };
  }
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance =
    values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
  return { mean, std: Math.sqrt(variance), count: values.length };
}

export default function FactorDetailPage({ factorName }: { factorName: string }) {
  const [data, setData] = useState<FactorDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setData(null);
    setErr(null);
    setLoading(true);
    try {
      const url = `/api/admin/factors/${encodeURIComponent(factorName)}?endDate=&lookback=252`;
      const res = await fetch(url, { signal: controller.signal, cache: "no-store" });
      if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as ErrorPayload;
        throw new Error(
          apiErrorMessage(payload.error, httpStatusFallback(res.status, "加载因子详情")),
        );
      }
      const payload = (await res.json()) as FactorDetailResponse;
      if (seq !== requestSeqRef.current) return;
      setData(payload);
    } catch (error) {
      if (seq !== requestSeqRef.current) return;
      if (error instanceof DOMException && error.name === "AbortError") return;
      console.error("load factor detail failed:", error);
      setErr(error instanceof Error ? error.message : "加载因子详情失败");
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
        if (abortRef.current === controller) abortRef.current = null;
      }
    }
  }, [factorName]);

  useEffect(() => {
    void load();
    return () => {
      requestSeqRef.current += 1;
      abortRef.current?.abort();
    };
  }, [load]);

  const backLink = (
    <div style={{ marginBottom: 16 }}>
      <Link href="/admin/factors" className="link-button">
        ← 返回因子分析
      </Link>
    </div>
  );

  if (err) {
    return (
      <div className="page-stack">
        {backLink}
        <Alert
          type="error"
          showIcon
          message={`加载失败：${err}`}
          action={
            <Button size="small" loading={loading} onClick={() => void load()}>
              重试
            </Button>
          }
        />
      </div>
    );
  }
  if (!data) {
    return (
      <div className="page-stack">
        {backLink}
        <Card>
          <Skeleton active paragraph={{ rows: 6 }} />
          <p style={{ color: "var(--muted)", marginTop: 16, marginBottom: 0 }}>
            正在按日计算该因子的 IC、分层收益与覆盖率（首次计算可能需要数十秒）…
          </p>
        </Card>
      </div>
    );
  }

  const icStats = computeIcStats(data.icSeries);
  const icMean = icStats.mean;
  const icColor = icMean === null ? undefined : icMean > 0 ? "var(--up)" : icMean < 0 ? "var(--down)" : undefined;
  const lsColor = data.longShortCumRet > 0 ? "var(--up)" : data.longShortCumRet < 0 ? "var(--down)" : undefined;

  return (
    <div className="page-stack">
      <div className="page-head">
        <div>
          <h1 className="page-title">{data.factorName}</h1>
          <p className="page-subtitle">
            <b>{data.dimension}</b>
            {data.formula ? (
              <>
                {" "}· <code>{data.formula}</code>
              </>
            ) : null}
          </p>
        </div>
        <div className="page-head-actions">{backLink}</div>
      </div>

      <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
        <Col xs={12} sm={8} lg={4}>
          <Card>
            <Statistic
              title="IC 均值"
              value={icMean === null ? "—" : icMean}
              precision={icMean === null ? undefined : 4}
              valueStyle={icColor ? { color: icColor } : undefined}
            />
          </Card>
        </Col>
        <Col xs={12} sm={8} lg={4}>
          <Card>
            <Statistic
              title="IC 标准差"
              value={icStats.std === null ? "—" : icStats.std}
              precision={icStats.std === null ? undefined : 4}
              valueStyle={{ color: "var(--muted)" }}
            />
          </Card>
        </Col>
        <Col xs={12} sm={8} lg={4}>
          <Card>
            <Statistic title="有效样本天数" value={icStats.count} suffix={`/ ${data.icSeries.length}`} />
          </Card>
        </Col>
        <Col xs={12} sm={12} lg={6}>
          <Card>
            <Statistic
              title="多空累计收益"
              value={data.longShortCumRet}
              precision={4}
              valueStyle={{ color: lsColor }}
            />
          </Card>
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <Card>
            <Statistic
              title="平均覆盖率"
              value={data.coverage.avgPct <= 1 ? data.coverage.avgPct * 100 : data.coverage.avgPct}
              precision={2}
              suffix="%"
            />
          </Card>
        </Col>
      </Row>

      <Card title="每日 IC 时序" style={{ marginBottom: 16 }}>
        <FactorIcSeriesChart series={data.icSeries} />
      </Card>
      <Card title="十分位分层收益" style={{ marginBottom: 16 }}>
        <FactorDecileChart deciles={data.deciles} longShortCumRet={data.longShortCumRet} />
      </Card>
      <Card title="样本覆盖率 (%)" style={{ marginBottom: 16 }}>
        <FactorCoverageChart
          coverage={{ [data.factorName]: data.coverage }}
          factorOrder={[data.factorName]}
        />
      </Card>
      <Card title="原始值分布">
        <RawValuesDistribution factorName={data.factorName} />
      </Card>
    </div>
  );
}
