import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { dataService } from "@/lib/data-service";
import { DEFAULT_LIST_CACHE_MS, DEFAULT_LIST_SIZE } from "@/lib/realtime-constants";

export const runtime = "nodejs";

interface CachedEntry {
  codes: string[];
  expiresAt: number;
}

let cache: CachedEntry | null = null;

export async function GET() {
  await requirePermission("realtime:read");
  const now = Date.now();
  if (cache && cache.expiresAt > now) {
    return NextResponse.json({ codes: cache.codes });
  }
  // Real Top-N by latest-trading-day 成交额. DuckDB CTE:
  //   QUALIFY ROW_NUMBER() OVER (PARTITION BY code ORDER BY date DESC) = 1
  // picks each code's most recent row's amount; we then ORDER BY amount DESC
  // and LIMIT N. Implemented in dataService.getTopByAmount (see Step 5.5).
  const codes = await dataService.getTopByAmount(DEFAULT_LIST_SIZE);
  cache = { codes, expiresAt: now + DEFAULT_LIST_CACHE_MS };
  return NextResponse.json({ codes });
}
