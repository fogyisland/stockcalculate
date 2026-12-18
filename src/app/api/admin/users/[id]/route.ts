import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { invalidateAuthUser } from "@/lib/auth-cache";
import { withApiErrorMapping } from "@/lib/api-error";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

export const PATCH = withApiErrorMapping<{ id: string }>(async (req, ctx) => {
  const me = await requirePermission("admin:user");
  const { id: idStr } = await ctx.params;
  const id = Number(idStr);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "invalid id" }, { status: 400 });
  }

  const body = (await req.json().catch(() => null)) as {
    username?: unknown;
    password?: unknown;
    displayName?: string | null;
    email?: string | null;
    isActive?: boolean;
    roles?: string[];
  } | null;
  if (!body) {
    return NextResponse.json({ error: "invalid request" }, { status: 400 });
  }
  if ("username" in body && body.username !== undefined) {
    return NextResponse.json({ error: "username immutable" }, { status: 400 });
  }
  if ("password" in body && body.password !== undefined) {
    return NextResponse.json({ error: "use /password endpoint" }, { status: 400 });
  }
  if (typeof body.isActive === "boolean" && body.isActive === false && id === me.id) {
    return NextResponse.json({ error: "cannot disable self" }, { status: 400 });
  }

  const existing = await prisma.user.findUnique({
    where: { id },
    include: { roles: true }
  });
  if (!existing) {
    return NextResponse.json({ error: "user not found" }, { status: 404 });
  }

  const data: {
    displayName?: string | null;
    email?: string | null;
    isActive?: boolean;
  } = {};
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
    if (emailVal !== null && emailVal !== undefined && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(emailVal)) {
      return NextResponse.json({ error: "invalid email" }, { status: 400 });
    }
    data.email = emailVal ?? null;
  }
  if (typeof body.isActive === "boolean") data.isActive = body.isActive;

  if (Array.isArray(body.roles)) {
    if (body.roles.length === 0) {
      return NextResponse.json({ error: "roles must be non-empty array" }, { status: 400 });
    }
    const validRoles = await prisma.role.findMany({
      where: { code: { in: body.roles } },
      select: { id: true }
    });
    if (validRoles.length !== body.roles.length) {
      return NextResponse.json({ error: "unknown role code" }, { status: 400 });
    }
    await prisma.$transaction([
      prisma.userRole.deleteMany({ where: { userId: id } }),
      prisma.user.update({
        where: { id },
        data: {
          ...data,
          roles: { create: validRoles.map(r => ({ roleId: r.id })) }
        }
      })
    ]);
  } else if (Object.keys(data).length > 0) {
    await prisma.user.update({ where: { id }, data });
  }
  if (data.isActive === false) {
    await prisma.session.deleteMany({ where: { userId: id } });
  }
  invalidateAuthUser(id);

  const updated = await prisma.user.findUnique({
    where: { id },
    select: {
      id: true, username: true, displayName: true, email: true,
      isActive: true, createdAt: true,
      roles: { select: { role: { select: { code: true } } } }
    }
  });
  if (!updated) {
    return NextResponse.json({ error: "user not found" }, { status: 404 });
  }
  return NextResponse.json({
    user: {
      id: updated.id, username: updated.username, displayName: updated.displayName,
      email: updated.email, isActive: updated.isActive,
      createdAt: updated.createdAt.toISOString(),
      roles: updated.roles.map(r => r.role.code)
    }
  });
});

export const DELETE = withApiErrorMapping<{ id: string }>(async (_req, ctx) => {
  const me = await requirePermission("admin:user");
  const { id: idStr } = await ctx.params;
  const id = Number(idStr);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "invalid id" }, { status: 400 });
  }

  if (id === me.id) {
    return NextResponse.json({ error: "cannot delete self" }, { status: 400 });
  }

  const target = await prisma.user.findUnique({
    where: { id },
    include: { roles: { include: { role: { include: { permissions: { include: { permission: true } } } } } } }
  });
  if (!target) {
    return NextResponse.json({ error: "user not found" }, { status: 404 });
  }

  const targetIsAdmin = target.roles.some(ur =>
    ur.role.permissions.some(rp => rp.permission.code === "admin:user")
  );
  if (targetIsAdmin) {
    const adminUserIds = await prisma.userRole.findMany({
      where: { role: { permissions: { some: { permission: { code: "admin:user" } } } } },
      select: { userId: true }
    });
    const adminIds = new Set(adminUserIds.map(ur => ur.userId));
    if (adminIds.size === 1 && adminIds.has(id)) {
      return NextResponse.json({ error: "last admin" }, { status: 400 });
    }
  }

  await prisma.user.delete({ where: { id } });
  invalidateAuthUser(id);
  return NextResponse.json({ deleted: true, id });
});
