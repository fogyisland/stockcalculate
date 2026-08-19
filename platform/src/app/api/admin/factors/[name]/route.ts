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

    // The python-bridge spawns `python -m factor_pipeline <args>`; the
    // entry point dispatches on sys.argv[1], so the subcommand name
    // MUST be the first positional arg or Python exits with "unknown
    // command: --date".
    //
    // run_factor_analysis already returns dailyIc + deciles + coverage
    // in one dict, so a single call is sufficient (the brief's 3-way
    // Promise.all would 3× the cost and exceeds the 90s timeout).
    const stdout = await runPythonAnalysis([
      "factor_analysis",
      "--date", endDate,
      "--lookback", String(lookback),
      "--output", "-",
    ], 600_000).catch((e) => {
      throw new Error(`factor analysis failed: ${(e as Error).message}`);
    });

    // __main__.py prints json.dumps(result) then a final STATUS=ok line;
    // join everything except the trailing sentinel and parse.
    const lines = stdout.trim().split("\n");
    const jsonLines = lines[lines.length - 1] === "STATUS=ok"
      ? lines.slice(0, -1)
      : lines;
    const fullResult = JSON.parse(jsonLines.join("\n"));

    const icMap = fullResult.dailyIc?.[name] ?? {};
    const icSeries = Object.entries(icMap)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, ic]) => ({ date, ic: ic as number | null }));

    const decileRecord = fullResult.deciles?.[name] ?? {
      deciles: [],
      longShortCumRet: 0.0,
      factorName: name,
      endDate,
      lookback,
    };

    const cov = fullResult.coverage?.[name] ?? {
      avgPct: 0, minPct: 0, maxPct: 0, daysObserved: 0,
    };

    const response: FactorDetailResponse = {
      factorName: name,
      dimension: cat.dimension,
      formula: cat.formula,
      icSeries,
      deciles: (decileRecord.deciles ?? []).map(
        (d: { decile: number; meanDailyRet: number; cumRet: number }) => ({
          decile: d.decile,
          meanDailyRet: d.meanDailyRet,
          cumRet: d.cumRet,
        }),
      ),
      longShortCumRet: decileRecord.longShortCumRet ?? 0,
      coverage: cov,
      endDate,
      lookback,
    };
    return NextResponse.json(response);
  },
);
