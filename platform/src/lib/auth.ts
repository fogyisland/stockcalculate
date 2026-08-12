import { prisma } from "./prisma";
import { hashPassword, verifyPassword } from "./password";
import {
  createSessionToken,
  getSessionExpiry,
  setSessionCookie,
  clearSessionCookie,
  getSessionToken
} from "./session";
import type { AuthUser } from "@/types/auth";
import { UnauthorizedError, ForbiddenError } from "./api-error";

export async function getUserPermissions(
  userId: number
): Promise<{ permissions: string[]; roles: string[] }> {
  const userRoles = await prisma.userRole.findMany({
    where: { userId },
    include: {
      role: {
        include: {
          permissions: { include: { permission: true } }
        }
      }
    }
  });

  const permissions = new Set<string>();
  const roles = new Set<string>();
  for (const ur of userRoles) {
    roles.add(ur.role.code);
    for (const rp of ur.role.permissions) {
      permissions.add(rp.permission.code);
    }
  }

  return {
    permissions: Array.from(permissions),
    roles: Array.from(roles)
  };
}

export async function getCurrentUser(): Promise<AuthUser | null> {
  const token = await getSessionToken();
  if (!token) return null;

  const session = await prisma.session.findUnique({
    where: { token },
    include: { user: true }
  });
  if (!session || session.expiresAt < new Date()) return null;

  const { permissions, roles } = await getUserPermissions(session.userId);
  return {
    id: session.user.id,
    username: session.user.username,
    displayName: session.user.displayName,
    email: session.user.email,
    createdAt: session.user.createdAt.toISOString(),
    permissions,
    roles
  };
}

export async function login(username: string, password: string): Promise<AuthUser> {
  const user = await prisma.user.findUnique({
    where: { username }
  });
  if (!user || !user.isActive) {
    throw new Error("invalid credentials");
  }

  const ok = await verifyPassword(password, user.passwordHash);
  if (!ok) {
    throw new Error("invalid credentials");
  }

  const token = createSessionToken();
  const expiresAt = getSessionExpiry();
  await prisma.session.create({
    data: { userId: user.id, token, expiresAt }
  });
  await setSessionCookie(token, expiresAt);

  const { permissions, roles } = await getUserPermissions(user.id);
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    email: user.email,
    createdAt: user.createdAt.toISOString(),
    permissions,
    roles
  };
}

export async function logout(): Promise<void> {
  const token = await getSessionToken();
  if (token) {
    await prisma.session.deleteMany({ where: { token } });
  }
  await clearSessionCookie();
}

export async function requirePermission(code: string): Promise<AuthUser> {
  const user = await getCurrentUser();
  if (!user) {
    throw new UnauthorizedError();
  }
  if (!user.permissions.includes(code)) {
    throw new ForbiddenError(`missing permission: ${code}`);
  }
  return user;
}

export { hashPassword };
