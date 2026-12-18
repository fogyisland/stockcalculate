import { NextRequest, NextResponse } from "next/server";
import { withApiErrorMapping } from "@/lib/api-error";
import { requirePermission } from "@/lib/auth";
import { dataService } from "@/lib/data-service";
import { TtlCache } from "@/lib/ttl-cache";

export const runtime = "nodejs";

interface SearchHit {
  code: string;
  name: string;
  market: string;
}

const SEARCH_TTL_MS = 30_000;
const searchCache = new TtlCache<SearchHit[]>(200);

export const GET = withApiErrorMapping(async (req: NextRequest) => {
  await requirePermission("data:read");
  const url = new URL(req.url);
  const q = (url.searchParams.get("q") ?? "").trim();
  if (q.length === 0) {
    return NextResponse.json({ items: [] });
  }
  try {
    const key = q.toLowerCase();
    const items = await searchCache.get(key, SEARCH_TTL_MS, async () => {
      // dataService.listStocks already filters by `q` against code + name LIKE.
      // We cap to 20 hits for the Modal's responsiveness.
      const { items: rows } = await dataService.listStocks({ q, page: 1, pageSize: 20 });
      return rows.map((it) => ({
        code: it.code,
        name: it.name,
        market: it.market,
      }));
    });
    return NextResponse.json({ items });
  } catch (err) {
    console.error("[stocks/search] query failed:", err);
    return NextResponse.json({ error: "search failed" }, { status: 500 });
  }
});
