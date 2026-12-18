import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { apiHandler } from "@/lib/api-error";

export const runtime = "nodejs";

// Phase 11 T8 — Step 9: full factor catalog (admin view).
//
// Returns every row from ``factorcatalog`` ordered by (dimension,
// factorName). The catalog is the source of truth for which factors
// the pipeline computes — the admin UI renders this as a table to
// sanity-check T4's seed list.
//
// Post-T4 the catalog has 39 factors. Post-T4-R1 deletion of 2 LHB-seat
// factors brings it to 37. No filter on ``enabled`` here — admin can
// see disabled rows so they can flip them back on if needed.
export const GET = apiHandler(async (_req: NextRequest) => {
  await requirePermission("report:config");
  const rows = await prisma.factorCatalog.findMany({
    orderBy: [{ dimension: "asc" }, { factorName: "asc" }],
  });
  return NextResponse.json({ factors: rows, count: rows.length });
});