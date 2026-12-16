import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { withApiErrorMapping } from "@/lib/api-error";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

export const GET = withApiErrorMapping(async () => {
  await requirePermission("admin:user");
  const roles = await prisma.role.findMany({
    select: { code: true, name: true },
    orderBy: { id: "asc" }
  });
  return NextResponse.json({ roles });
});
