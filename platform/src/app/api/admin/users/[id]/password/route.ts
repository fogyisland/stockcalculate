import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { invalidateAuthUser } from "@/lib/auth-cache";
import { withApiErrorMapping } from "@/lib/api-error";
import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";

export const runtime = "nodejs";

export const POST = withApiErrorMapping<{ id: string }>(async (req, ctx) => {
  await requirePermission("admin:user");
  const { id: idStr } = await ctx.params;
  const id = Number(idStr);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "invalid id" }, { status: 400 });
  }

  const body = (await req.json().catch(() => null)) as { password?: string } | null;
  if (!body || typeof body.password !== "string" || body.password.length < 6 || body.password.length > 128) {
    return NextResponse.json({ error: "password length must be 6-128" }, { status: 400 });
  }

  const existing = await prisma.user.findUnique({ where: { id } });
  if (!existing) {
    return NextResponse.json({ error: "user not found" }, { status: 404 });
  }

  const passwordHash = await hashPassword(body.password);
  await prisma.$transaction([
    prisma.user.update({ where: { id }, data: { passwordHash } }),
    prisma.session.deleteMany({ where: { userId: id } }),
  ]);
  invalidateAuthUser(id);
  return NextResponse.json({ ok: true });
});
