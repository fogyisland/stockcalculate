import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { withApiErrorMapping } from "@/lib/api-error";
import { dataService } from "@/lib/data-service";

export const runtime = "nodejs";

const CODE_RE = /^\d{6}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const GET = withApiErrorMapping<{ code: string }>(async (req, ctx) => {
  await requirePermission("data:read");
  const { code } = await ctx.params;
  if (!CODE_RE.test(code)) {
    return NextResponse.json({ error: "invalid stock code" }, { status: 400 });
  }
  const { period = "5", date } = Object.fromEntries(req.nextUrl.searchParams);
  if (period !== "5" && period !== "10") {
    return NextResponse.json({ error: "invalid period" }, { status: 400 });
  }
  if (date && !ISO_DATE_RE.test(date)) {
    return NextResponse.json({ error: "invalid date" }, { status: 400 });
  }
  const bars = await dataService.getMinute(code, period, date);
  return NextResponse.json({ bars });
});
