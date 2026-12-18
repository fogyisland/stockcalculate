import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { invalidateAuthSession, invalidateAuthUser } from "@/lib/auth-cache";
import { withApiErrorMapping } from "@/lib/api-error";
import { getSessionToken } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { hashPassword, verifyPassword } from "@/lib/password";

export const runtime = "nodejs";

export const POST = withApiErrorMapping(async (req: NextRequest) => {
  const me = await getCurrentUser();
  if (!me) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const body = (await req.json().catch(() => null)) as {
    currentPassword?: string;
    newPassword?: string;
  } | null;
  if (!body) {
    return NextResponse.json({ error: "invalid request" }, { status: 400 });
  }
  if (typeof body.currentPassword !== "string" || body.currentPassword.length === 0) {
    return NextResponse.json({ error: "currentPassword required" }, { status: 400 });
  }
  if (typeof body.newPassword !== "string" || body.newPassword.length < 6 || body.newPassword.length > 128) {
    return NextResponse.json({ error: "newPassword length must be 6-128" }, { status: 400 });
  }

  const user = await prisma.user.findUnique({ where: { id: me.id } });
  if (!user) {
    return NextResponse.json({ error: "user not found" }, { status: 404 });
  }

  const ok = await verifyPassword(body.currentPassword, user.passwordHash);
  if (!ok) {
    return NextResponse.json({ error: "currentPassword incorrect" }, { status: 400 });
  }

  const passwordHash = await hashPassword(body.newPassword);
  await prisma.$transaction([
    prisma.user.update({ where: { id: me.id }, data: { passwordHash } }),
    prisma.session.deleteMany({ where: { userId: me.id } })
  ]);
  const token = await getSessionToken();
  if (token) invalidateAuthSession(token);
  invalidateAuthUser(me.id);

  return NextResponse.json({ ok: true });
});
