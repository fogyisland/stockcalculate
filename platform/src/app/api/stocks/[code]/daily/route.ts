import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { withApiErrorMapping } from "@/lib/api-error";
import { dataService } from "@/lib/data-service";

export const runtime = "nodejs";

export const GET = withApiErrorMapping<{ code: string }>(async (req, ctx) => {
  await requirePermission("data:read");
  const { code } = await ctx.params;
  const { start, end, adjust = "none" } =
    Object.fromEntries(req.nextUrl.searchParams);
  const bars = await dataService.getDaily(code, {
    start,
    end,
    adjust: (adjust as "none" | "qfq" | "hfq") || "none"
  });
  return NextResponse.json({
    bars,
    note: bars.length === 0 ? "no data" : undefined
  });
});
