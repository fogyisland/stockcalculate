import { NextResponse } from "next/server";
import { dataService } from "@/lib/data-service";
import { requirePermission } from "@/lib/auth";
import { TtlCache } from "@/lib/ttl-cache";

export const runtime = "nodejs";

/** The only market codes present in stock_list. */
const MARKETS = ["SH", "SZ", "BJ"];
const FACETS_TTL_MS = 60_000;

interface Facets {
  industries: string[];
  markets: string[];
}

// stock_list changes rarely; cache facets so screener page loads don't rescan
// the whole parquet on every request.
const facetsCache = new TtlCache<Facets>(4);

async function loadFacets(): Promise<Facets> {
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
  return { industries, markets: MARKETS };
}

export async function GET() {
  await requirePermission("screener:run");

  try {
    const facets = await facetsCache.get("all", FACETS_TTL_MS, loadFacets);
    return NextResponse.json(facets);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "facets query failed";
    console.error("screener/facets failed:", e);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
