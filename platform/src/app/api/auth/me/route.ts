import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export async function GET() {
  const user = await getCurrentUser();
  return NextResponse.json({ user });
}

export async function PATCH(req: NextRequest) {
  const me = await getCurrentUser();
  if (!me) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const body = (await req.json().catch(() => null)) as {
    username?: unknown;
    displayName?: string | null;
    email?: string | null;
  } | null;
  if (!body) {
    return NextResponse.json({ error: "invalid request" }, { status: 400 });
  }
  if ("username" in body && body.username !== undefined) {
    return NextResponse.json({ error: "username immutable" }, { status: 400 });
  }

  const data: { displayName?: string | null; email?: string | null } = {};
  if ("displayName" in body) data.displayName = body.displayName;
  if ("email" in body) {
    const emailVal = body.email;
    if (emailVal !== null && emailVal !== undefined && !EMAIL_RE.test(emailVal)) {
      return NextResponse.json({ error: "invalid email" }, { status: 400 });
    }
    data.email = emailVal ?? null;
  }

  if (Object.keys(data).length > 0) {
    await prisma.user.update({ where: { id: me.id }, data });
  }

  const updated = await prisma.user.findUnique({
    where: { id: me.id },
    select: { id: true, username: true, displayName: true, email: true }
  });
  if (!updated) {
    return NextResponse.json({ error: "user not found" }, { status: 404 });
  }

  const { permissions, roles } = await import("@/lib/auth").then(m =>
    m.getUserPermissions(updated.id)
  );
  return NextResponse.json({
    user: {
      id: updated.id,
      username: updated.username,
      displayName: updated.displayName,
      email: updated.email,
      permissions,
      roles
    }
  });
}
