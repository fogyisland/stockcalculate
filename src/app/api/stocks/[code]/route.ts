import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { withApiErrorMapping } from "@/lib/api-error";
import { dataService } from "@/lib/data-service";

export const runtime = "nodejs";

export const GET = withApiErrorMapping<{ code: string }>(async (_req, ctx) => {
  await requirePermission("data:read");
  const { code } = await ctx.params;
  const stock = await dataService.getStock(code);
  if (!stock) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ stock, hasDaily: dataService.hasDaily(code) });
});
