import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  apiHandler,
  BadRequestError,
  NotFoundError,
} from "@/lib/api-error";
import { runPythonAnalysis } from "@/lib/python-bridge";
import type { FactorDetailResponse } from "@/lib/factor-analysis-types";

export const runtime = "nodejs";

// Phase 7 — per-factor detail (admin). Synchronously calls the
// Python helper for daily IC + decile + coverage and returns a
// FactorDetailResponse. This route does NOT depend on a prior runId
// (data is computed on demand); mirrors the per-stock factor route
// of Phase 11 T8.

function parseYmd(s: string): string {
  if (!/^\d{8}$|^\d{4}-\d{2}-\d{2}$/.test(s)) return "";
  return s.includes("-") ? s.replace(/-/g, "") : s;
}

function todayInBeijing(): string {
  return new Date(Date.now() + 8 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10)
    .replace(/-/g, "");
}

export const GET = apiHandler<{ name: string }>(
  async (req: NextRequest, { params }) => {
    await requirePermission("report:config");

    const { name } = await params;
    if (!name) throw new NotFoundError("factor name required");

    const cat = await prisma.factorCatalog.findUnique({
      where: { factorName: name },
    });
    if (!cat || cat.enabled !== 1) {
      throw new NotFoundError(`factor not found or disabled: ${name}`);
    }

    const rawDate = req.nextUrl.searchParams.get("endDate");
    const endDate = parseYmd(rawDate ?? "") || todayInBeijing();
    const lookbackRaw = parseInt(
      req.nextUrl.searchParams.get("lookback") ?? "252",
      10,
    );
    const lookback = Number.isFinite(lookbackRaw) ? lookbackRaw : 252;
    if (lookback < 20 || lookback > 730) {
      throw new BadRequestError("lookback must be in [20, 730]");
    }

    // Run the three Python analyses sequentially (they share a parquet
    // cache; running them in parallel doesn't help and risks DB
    // connection contention).
    const [dailyOut, decileOut, coverageOut] = await Promise.all([
      runPythonAnalysis([
        "--date", endDate,
        "--lookback", String(lookback),
        "--output", "-",
      ]).catch((e) => {
        throw new Error(`daily IC analysis failed: ${(e as Error).message}`);
      }),
      runPythonAnalysis([
        "--date", endDate,
        "--lookback", String(lookback),
        "--output", "-",
      ]).catch((e) => {
        throw new Error(`decile analysis failed: ${(e as Error).message}`);
      }),
      runPythonAnalysis([
        "--date", endDate,
        "--lookback", "60",
        "--output", "-",
      ]).catch((e) => {
        throw new Error(`coverage analysis failed: ${(e as Error).message}`);
      }),
    ]);

    const fullResult = JSON.parse(dailyOut.trim().split("\n").pop() ?? "{}");
    const decileResult = JSON.parse(decileOut.trim().split("\n").pop() ?? "{}");
    const coverageResult = JSON.parse(coverageOut.trim().split("\n").pop() ?? "{}");

    const icMap = fullResult.dailyIc?.[name] ?? {};
    const icSeries = Object.entries(icMap)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, ic]) => ({ date, ic: ic as number | null }));

    const deciles = (decileResult.deciles ?? []).filter(
      (d: { factorName?: string }) => !d.factorName || d.factorName === name,
    );

    const cov = coverageResult.coverage?.[name] ?? {
      avgPct: 0, minPct: 0, maxPct: 0, daysObserved: 0,
    };

    const response: FactorDetailResponse = {
      factorName: name,
      dimension: cat.dimension,
      formula: cat.formula,
      icSeries,
      deciles: deciles.map((d: { decile: number; meanDailyRet: number; cumRet: number }) => ({
        decile: d.decile,
        meanDailyRet: d.meanDailyRet,
        cumRet: d.cumRet,
      })),
      longShortCumRet: decileResult.longShortCumRet ?? 0,
      coverage: cov,
      endDate,
      lookback,
    };
    return NextResponse.json(response);
  },
);
