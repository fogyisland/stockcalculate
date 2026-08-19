import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { apiHandler } from "@/lib/api-error";
import type { FactorCatalogRow } from "@/lib/factor-analysis-types";

export const runtime = "nodejs";

export const GET = apiHandler(async () => {
  await requirePermission("report:config");
  const rows = await prisma.factorCatalog.findMany({
    orderBy: { factorName: "asc" },
  });
  const dto: FactorCatalogRow[] = rows.map((r) => ({
    factorName: r.factorName,
    dimension: r.dimension,
    formula: r.formula,
    source: r.source,
    enabled: r.enabled,
    createdAt: r.createdAt.toISOString(),
  }));
  return NextResponse.json({ rows: dto });
});
