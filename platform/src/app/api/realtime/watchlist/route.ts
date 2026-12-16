import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/auth";
import { withApiErrorMapping } from "@/lib/api-error";
import { dataService } from "@/lib/data-service";
import { MAX_WATCHLIST_SIZE } from "@/lib/realtime-constants";

export const runtime = "nodejs";

export const GET = withApiErrorMapping(async () => {
  const user = await requirePermission("realtime:read");
  const rows = await prisma.userWatchlist.findMany({
    where: { userId: user.id },
    select: { code: true },
    orderBy: { createdAt: "asc" },
  });
  return NextResponse.json({ codes: rows.map((r) => r.code) });
});

export const POST = withApiErrorMapping(async (req: NextRequest) => {
  const user = await requirePermission("realtime:read");
  const body = (await req.json().catch(() => null)) as { code?: string } | null;
  if (!body || typeof body.code !== "string" || !/^\d{6}$/.test(body.code)) {
    return NextResponse.json({ error: "code must be 6-digit string" }, { status: 400 });
  }
  // Validate against stock_list so we don't accept garbage codes
  const stock = await dataService.getStock(body.code);
  if (!stock) {
    return NextResponse.json({ error: "unknown code" }, { status: 400 });
  }

  const existing = await prisma.userWatchlist.count({ where: { userId: user.id } });
  const alreadyHas = await prisma.userWatchlist.findUnique({
    where: { userId_code: { userId: user.id, code: body.code } },
  });
  if (!alreadyHas && existing >= MAX_WATCHLIST_SIZE) {
    return NextResponse.json({ error: `watchlist full (max ${MAX_WATCHLIST_SIZE})` }, { status: 400 });
  }

  if (!alreadyHas) {
    await prisma.userWatchlist.create({ data: { userId: user.id, code: body.code } });
  }

  const rows = await prisma.userWatchlist.findMany({
    where: { userId: user.id },
    select: { code: true },
    orderBy: { createdAt: "asc" },
  });
  return NextResponse.json({ codes: rows.map((r) => r.code) });
});
