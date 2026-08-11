import { NextResponse } from "next/server";
import { dataService } from "@/lib/data-service";
import { requirePermission } from "@/lib/auth";

export const runtime = "nodejs";

/** The only market codes present in stock_list. */
const MARKETS = ["SH", "SZ", "BJ"];

export async function GET() {
  await requirePermission("screener:run");

  try {
    // stock_list is ~5k rows and already registered as a DuckDB view, so a full
    // scan through the existing connection is cheaper than opening a second
    // DuckDB instance just to run a DISTINCT.
    const { items } = await dataService.listStocks({ page: 1, pageSize: 100000 });

    const seen = new Set<string>();
    for (const s of items) {
      const industry = typeof s.industry === "string" ? s.industry.trim() : "";
      if (industry !== "") seen.add(industry);
    }
    const industries = Array.from(seen).sort((a, b) => a.localeCompare(b, "zh-CN"));

    return NextResponse.json({ industries, markets: MARKETS });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "facets query failed";
    console.error("screener/facets failed:", e);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
