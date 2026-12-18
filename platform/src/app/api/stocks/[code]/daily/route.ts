import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { withApiErrorMapping } from "@/lib/api-error";
import { dataService } from "@/lib/data-service";

export const runtime = "nodejs";

const CODE_RE = /^\d{6}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_ADJUST = new Set(["none", "qfq", "hfq"]);

export const GET = withApiErrorMapping<{ code: string }>(async (req, ctx) => {
  await requirePermission("data:read");
  const { code } = await ctx.params;
  if (!CODE_RE.test(code)) {
    return NextResponse.json({ error: "invalid stock code" }, { status: 400 });
  }
  const { start, end, adjust = "none" } =
    Object.fromEntries(req.nextUrl.searchParams);
  if (start && !ISO_DATE_RE.test(start)) {
    return NextResponse.json({ error: "invalid start date" }, { status: 400 });
  }
  if (end && !ISO_DATE_RE.test(end)) {
    return NextResponse.json({ error: "invalid end date" }, { status: 400 });
  }
  if (!VALID_ADJUST.has(adjust)) {
    return NextResponse.json({ error: "invalid adjust" }, { status: 400 });
  }
  const bars = await dataService.getDaily(code, {
    start,
    end,
    adjust: adjust as "none" | "qfq" | "hfq",
  });
  return NextResponse.json({
    bars,
    note: bars.length === 0 ? "no data" : undefined
  });
});
