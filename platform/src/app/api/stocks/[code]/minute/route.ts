import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { dataService } from "@/lib/data-service";

export const runtime = "nodejs";

export async function GET(req: NextRequest, ctx: { params: Promise<{ code: string }> }) {
  await requirePermission("data:read");
  const { code } = await ctx.params;
  const { period = "5", date } = Object.fromEntries(req.nextUrl.searchParams);
  const bars = await dataService.getMinute(code, period as "5" | "10", date);
  return NextResponse.json({ bars });
}
