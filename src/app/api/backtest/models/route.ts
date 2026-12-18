import { NextResponse } from "next/server";
import { apiHandler } from "@/lib/api-error";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

export const GET = apiHandler(async () => {
  await requirePermission("backtest:run");
  const models = await prisma.modelArtifact.findMany({
    orderBy: [{ isActive: "desc" }, { trainDate: "desc" }],
    select: {
      version: true,
      trainDate: true,
      isActive: true,
      accuracy: true,
    },
    take: 20,
  });
  return NextResponse.json({ models });
});
