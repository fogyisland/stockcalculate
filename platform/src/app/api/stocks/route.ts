import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { dataService } from "@/lib/data-service";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  await requirePermission("data:read");
  const { market, q, page = "1", pageSize = "20" } =
    Object.fromEntries(req.nextUrl.searchParams);
  const result = await dataService.listStocks({
    market: market || undefined,
    q: q || undefined,
    page: Math.max(1, Number(page)),
    pageSize: Math.min(100, Math.max(1, Number(pageSize)))
  });
  return NextResponse.json(result);
}
