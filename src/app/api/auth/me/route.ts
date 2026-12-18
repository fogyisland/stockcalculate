import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, getUserPermissions } from "@/lib/auth";
import { invalidateAuthUser } from "@/lib/auth-cache";
import { withApiErrorMapping } from "@/lib/api-error";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export const GET = withApiErrorMapping(async () => {
  const user = await getCurrentUser();
  return NextResponse.json({ user });
});

export const PATCH = withApiErrorMapping(async (req: NextRequest) => {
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
  if ("displayName" in body) {
    if (body.displayName !== null && body.displayName !== undefined) {
      if (typeof body.displayName !== "string" || body.displayName.length > 64) {
        return NextResponse.json({ error: "invalid displayName" }, { status: 400 });
      }
      data.displayName = body.displayName.trim() || null;
    } else {
      data.displayName = null;
    }
  }
  if ("email" in body) {
    const emailVal = body.email;
    if (emailVal !== null && emailVal !== undefined && !EMAIL_RE.test(emailVal)) {
      return NextResponse.json({ error: "invalid email" }, { status: 400 });
    }
    data.email = emailVal ?? null;
  }

  if (Object.keys(data).length > 0) {
    await prisma.user.update({ where: { id: me.id }, data });
    invalidateAuthUser(me.id);
  }

  const updated = await getCurrentUser();
  if (!updated) {
    return NextResponse.json({ error: "user not found" }, { status: 404 });
  }

  const { permissions, roles } = await getUserPermissions(updated.id);
  return NextResponse.json({
    user: {
      id: updated.id,
      username: updated.username,
      displayName: updated.displayName,
      email: updated.email,
      createdAt: updated.createdAt,
      permissions,
      roles
    }
  });
});
