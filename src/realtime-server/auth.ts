/**
 * Validate session cookies against the same Prisma database as Next.js.
 * The realtime runtime is mounted inside the Next.js HTTP server process, but
 * keeps its own PrismaClient instead of depending on request-scoped helpers.
 */
import type { PrismaClient } from "@prisma/client";

const COOKIE_NAME = "sp_session";

export async function validateSessionCookie(
  prisma: PrismaClient,
  cookieHeader: string | undefined
): Promise<{ userId: number; username: string; permissions: string[] } | null> {
  if (!cookieHeader) return null;

  // Parse cookie header manually (no Next.js cookies() helper available here)
  const token = cookieHeader
    .split(";")
    .map((s) => s.trim())
    .find((s) => s.startsWith(`${COOKIE_NAME}=`))
    ?.slice(COOKIE_NAME.length + 1);
  if (!token) return null;

  const session = await prisma.session.findUnique({
    where: { token },
    include: {
      user: {
        include: {
          roles: {
            include: {
              role: {
                include: {
                  permissions: { include: { permission: true } },
                },
              },
            },
          },
        },
      },
    },
  });

  if (!session || session.expiresAt < new Date()) return null;
  if (!session.user.isActive) return null;

  const permissions = new Set<string>();
  for (const ur of session.user.roles) {
    for (const rp of ur.role.permissions) {
      permissions.add(rp.permission.code);
    }
  }

  return {
    userId: session.user.id,
    username: session.user.username,
    permissions: Array.from(permissions),
  };
}
