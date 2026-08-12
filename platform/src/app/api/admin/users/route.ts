import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

export async function GET() {
  await requirePermission("admin:user");
  const users = await prisma.user.findMany({
    select: {
      id: true,
      username: true,
      displayName: true,
      email: true,
      isActive: true,
      createdAt: true,
      roles: { select: { role: { select: { code: true } } } }
    },
    orderBy: { id: "asc" }
  });
  return NextResponse.json({
    users: users.map(u => ({
      id: u.id,
      username: u.username,
      displayName: u.displayName,
      email: u.email,
      isActive: u.isActive,
      createdAt: u.createdAt.toISOString(),
      roles: u.roles.map(r => r.role.code)
    }))
  });
}
