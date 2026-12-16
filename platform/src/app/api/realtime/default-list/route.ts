import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { ApiError } from "@/lib/api-error";
import { dataService } from "@/lib/data-service";
import { DEFAULT_LIST_CACHE_MS, DEFAULT_LIST_SIZE } from "@/lib/realtime-constants";
import { TtlCache } from "@/lib/ttl-cache";

export const runtime = "nodejs";

// TtlCache also deduplicates concurrent cold-cache requests.
const defaultListCache = new TtlCache<string[]>(1);

export async function GET() {
  try {
    await requirePermission("realtime:read");
  } catch (e) {
    if (e instanceof ApiError) {
      return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    }
    throw e;
  }
  // Real Top-N by latest-trading-day 成交额 — DuckDB CTE:
  //   QUALIFY ROW_NUMBER() OVER (PARTITION BY code ORDER BY date DESC) = 1
  // picks each code's most recent row's amount; we then ORDER BY amount DESC
  // and LIMIT N. Implemented in dataService.getTopByAmount (see Step 5.5).
  const codes = await defaultListCache.get("codes", DEFAULT_LIST_CACHE_MS, () =>
    dataService.getTopByAmount(DEFAULT_LIST_SIZE),
  );
  return NextResponse.json({ codes });
}
