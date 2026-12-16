import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { withApiErrorMapping } from "@/lib/api-error";
import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";

export const runtime = "nodejs";

const USERNAME_RE = /^[a-zA-Z0-9_]{3,32}$/;

export const GET = withApiErrorMapping(async () => {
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
});

export const POST = withApiErrorMapping(async (req: NextRequest) => {
  await requirePermission("admin:user");
  const body = (await req.json().catch(() => null)) as {
    username?: string;
    password?: string;
    displayName?: string | null;
    email?: string | null;
    roles?: string[];
  } | null;
  if (!body) {
    return NextResponse.json({ error: "invalid request" }, { status: 400 });
  }
  if (typeof body.username !== "string" || !USERNAME_RE.test(body.username)) {
    return NextResponse.json({ error: "username must match /^[a-zA-Z0-9_]{3,32}$/" }, { status: 400 });
  }
  if (typeof body.password !== "string" || body.password.length < 6) {
    return NextResponse.json({ error: "password length >= 6" }, { status: 400 });
  }
  if (!Array.isArray(body.roles) || body.roles.length === 0) {
    return NextResponse.json({ error: "roles must be non-empty array" }, { status: 400 });
  }

  const existing = await prisma.user.findUnique({ where: { username: body.username } });
  if (existing) {
    return NextResponse.json({ error: "username already exists" }, { status: 400 });
  }

  const validRoles = await prisma.role.findMany({
    where: { code: { in: body.roles } },
    select: { id: true, code: true }
  });
  if (validRoles.length !== body.roles.length) {
    return NextResponse.json({ error: "unknown role code" }, { status: 400 });
  }

  const passwordHash = await hashPassword(body.password);
  const user = await prisma.user.create({
    data: {
      username: body.username,
      passwordHash,
      displayName: body.displayName ?? null,
      email: body.email ?? null,
      roles: {
        create: validRoles.map(r => ({ roleId: r.id }))
      }
    },
    select: {
      id: true, username: true, displayName: true, email: true,
      isActive: true, createdAt: true,
      roles: { select: { role: { select: { code: true } } } }
    }
  });

  return NextResponse.json({
    users: [user].map(u => ({
      id: u.id, username: u.username, displayName: u.displayName, email: u.email,
      isActive: u.isActive, createdAt: u.createdAt.toISOString(),
      roles: u.roles.map(r => r.role.code)
    }))
  });
});
