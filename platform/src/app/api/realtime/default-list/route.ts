import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { withApiErrorMapping } from "@/lib/api-error";
import { dataService } from "@/lib/data-service";
import {
  DEFAULT_LIST_CACHE_MS,
  DEFAULT_LIST_SIZE,
  MAX_WATCHLIST_SIZE,
} from "@/lib/realtime-constants";
import { TtlCache } from "@/lib/ttl-cache";

export const runtime = "nodejs";

// TtlCache also deduplicates concurrent cold-cache requests.
const defaultListCache = new TtlCache<string[]>(1);

export const GET = withApiErrorMapping(async () => {
  await requirePermission("realtime:read");
  // Real Top-N by latest-trading-day 成交额 — DuckDB CTE:
  //   QUALIFY ROW_NUMBER() OVER (PARTITION BY code ORDER BY date DESC) = 1
  // picks each code's most recent row's amount; we then ORDER BY amount DESC
  // and LIMIT N. Implemented in dataService.getTopByAmount (see Step 5.5).
  // Read-only for compatibility with existing consumers. Use PUT below to
  // apply the whole list in one database operation.
  const codes = await defaultListCache.get("codes", DEFAULT_LIST_CACHE_MS, () =>
    dataService.getTopByAmount(DEFAULT_LIST_SIZE),
  );
  return NextResponse.json({ codes });
});

export const PUT = withApiErrorMapping(async () => {
  const user = await requirePermission("realtime:read");
  const codes = await defaultListCache.get("codes", DEFAULT_LIST_CACHE_MS, () =>
    dataService.getTopByAmount(DEFAULT_LIST_SIZE),
  );
  const validRows = await dataService.getStocksByCodes(codes);
  const validCodes = Array.from(new Set(validRows.map((stock) => stock.code)));
  const existingRows = await prisma.userWatchlist.findMany({
    where: { userId: user.id },
    select: { code: true },
  });
  const existingCodes = new Set(existingRows.map((row) => row.code));
  const remaining = Math.max(0, MAX_WATCHLIST_SIZE - existingRows.length);
  const additions = validCodes.filter((code) => !existingCodes.has(code)).slice(0, remaining);
  let added = 0;
  if (additions.length > 0) {
    const result = await prisma.userWatchlist.createMany({
      data: additions.map((code) => ({ userId: user.id, code })),
      skipDuplicates: true,
    });
    added = result.count;
  }
  const rows = await prisma.userWatchlist.findMany({
    where: { userId: user.id },
    select: { code: true },
    orderBy: { createdAt: "asc" },
  });
  return NextResponse.json({ codes: rows.map((row) => row.code), added });
});
