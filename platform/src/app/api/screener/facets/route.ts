import { NextResponse } from "next/server";
import { dataService } from "@/lib/data-service";
import { requirePermission } from "@/lib/auth";
import { withApiErrorMapping } from "@/lib/api-error";
import { TtlCache } from "@/lib/ttl-cache";

export const runtime = "nodejs";

/** The only market codes present in stock_list. */
const MARKETS = ["SH", "SZ", "BJ"];
const FACETS_TTL_MS = 300_000;

interface Facets {
  industries: string[];
  markets: string[];
}

// stock_list changes rarely; cache facets so screener page loads don't rescan
// the whole parquet on every request.
const facetsCache = new TtlCache<Facets>(4);

async function loadFacets(): Promise<Facets> {
  const raw = await dataService.listIndustries();
  const seen = new Set<string>();
  for (const industry of raw) {
    const trimmed = industry.trim();
    if (trimmed !== "") seen.add(trimmed);
  }
  const industries = Array.from(seen).sort((a, b) => a.localeCompare(b, "zh-CN"));
  return { industries, markets: MARKETS };
}

export const GET = withApiErrorMapping(async () => {
  await requirePermission("screener:run");

  try {
    const facets = await facetsCache.get("all", FACETS_TTL_MS, loadFacets);
    return NextResponse.json(facets);
  } catch (e) {
    console.error("screener/facets failed:", e);
    return NextResponse.json({ error: "facets query failed", code: "internal" }, { status: 500 });
  }
});
