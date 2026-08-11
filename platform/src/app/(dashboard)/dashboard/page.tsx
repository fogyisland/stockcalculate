import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { DashboardContent } from "./DashboardContent";

export default async function DashboardPage() {
  const user = await getCurrentUser();
  if (!user) return null;

  const [userCount, roleCount, permCount, sessionCount] = await Promise.all([
    prisma.user.count(),
    prisma.role.count(),
    prisma.permission.count(),
    prisma.session.count()
  ]);

  return (
    <DashboardContent
      displayName={user.displayName ?? ""}
      username={user.username}
      roles={user.roles}
      permissions={user.permissions}
      counts={{ userCount, roleCount, permCount, sessionCount }}
    />
  );
}
