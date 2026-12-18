import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { withApiErrorMapping } from "@/lib/api-error";
import { dataService, type ListStocksResult } from "@/lib/data-service";
import { TtlCache } from "@/lib/ttl-cache";

export const runtime = "nodejs";

const LIST_CACHE_TTL_MS = 15_000;
const listCache = new TtlCache<ListStocksResult>(64);

export const GET = withApiErrorMapping(async (req: NextRequest) => {
  await requirePermission("data:read");
  const { market = "", q = "", page = "1", pageSize = "20" } =
    Object.fromEntries(req.nextUrl.searchParams);
  const safePage = Math.max(1, Number(page) || 1);
  const safePageSize = Math.min(100, Math.max(1, Number(pageSize) || 20));
  const cacheKey = `${market}|${q}|${safePage}|${safePageSize}`;

  const result = await listCache.get(cacheKey, LIST_CACHE_TTL_MS, () =>
    dataService.listStocks({
      market: market || undefined,
      q: q || undefined,
      page: safePage,
      pageSize: safePageSize,
    })
  );
  return NextResponse.json(result);
});
