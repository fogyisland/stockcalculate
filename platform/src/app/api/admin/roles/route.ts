import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

export async function GET() {
  await requirePermission("admin:user");
  const roles = await prisma.role.findMany({
    select: { code: true, name: true },
    orderBy: { id: "asc" }
  });
  return NextResponse.json({ roles });
}
