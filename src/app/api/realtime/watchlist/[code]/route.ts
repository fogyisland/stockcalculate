import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/auth";
import { withApiErrorMapping } from "@/lib/api-error";

export const runtime = "nodejs";

export const DELETE = withApiErrorMapping<{ code: string }>(async (_req, ctx) => {
  const user = await requirePermission("realtime:read");
  const { code } = await ctx.params;
  if (!/^\d{6}$/.test(code)) {
    return NextResponse.json({ error: "invalid code" }, { status: 400 });
  }
  await prisma.userWatchlist.deleteMany({
    where: { userId: user.id, code },
  });
  const rows = await prisma.userWatchlist.findMany({
    where: { userId: user.id },
    select: { code: true },
    orderBy: { createdAt: "asc" },
  });
  return NextResponse.json({ codes: rows.map((r) => r.code) });
});
