import { NextRequest, NextResponse } from "next/server";
import { dataService } from "@/lib/data-service";

export const runtime = "nodejs";

interface SearchHit {
  code: string;
  name: string;
  market: string;
}

export async function GET(req: NextRequest) {
  const q = (req.nextUrl.searchParams.get("q") ?? "").trim();
  if (q.length === 0) {
    return NextResponse.json({ items: [] });
  }
  // dataService.listStocks already filters by `q` against code + name LIKE.
  // We cap to 20 hits for the Modal's responsiveness.
  const { items } = await dataService.listStocks({ q, page: 1, pageSize: 20 });
  const out: SearchHit[] = items.map((it) => ({
    code: it.code,
    name: it.name,
    market: it.market,
  }));
  return NextResponse.json({ items: out });
}
