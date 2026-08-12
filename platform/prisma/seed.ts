import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

const prisma = new PrismaClient();

const PERMISSIONS = [
  { code: "data:read", name: "查看数据" },
  { code: "screener:run", name: "运行选股" },
  { code: "backtest:run", name: "运行回测" },
  { code: "factor:run", name: "运行因子分析" },
  { code: "realtime:read", name: "查看实时行情" },
  { code: "report:export", name: "浏览与下载报告" },
  { code: "report:config", name: "配置报告调度" },
  { code: "job:run", name: "触发采集任务" },
  { code: "admin:user", name: "管理用户" },
  { code: "admin:role", name: "管理角色" }
];

const ROLE_PERMS: Record<string, string[]> = {
  admin: PERMISSIONS.map(p => p.code),
  researcher: ["data:read", "screener:run", "backtest:run", "factor:run", "report:export"],
  viewer: ["data:read", "realtime:read", "report:export"]
};

async function main() {
  for (const p of PERMISSIONS) {
    await prisma.permission.upsert({
      where: { code: p.code },
      update: { name: p.name },
      create: p
    });
  }

  for (const [code, name] of Object.entries({
    admin: "管理员",
    researcher: "研究员",
    viewer: "访客"
  })) {
    const role = await prisma.role.upsert({
      where: { code },
      update: { name },
      create: { code, name }
    });

    const permCodes = ROLE_PERMS[code];
    const perms = await prisma.permission.findMany({
      where: { code: { in: permCodes } }
    });
    await prisma.rolePermission.deleteMany({ where: { roleId: role.id } });
    await prisma.rolePermission.createMany({
      data: perms.map(p => ({ roleId: role.id, permissionId: p.id }))
    });
  }

  const passwordHash = await bcrypt.hash("admin", 10);
  const adminRole = await prisma.role.findUnique({ where: { code: "admin" } });
  if (!adminRole) throw new Error("admin role not found");

  const admin = await prisma.user.upsert({
    where: { username: "admin" },
    update: { passwordHash, isActive: true },
    create: {
      username: "admin",
      passwordHash,
      displayName: "系统管理员",
      isActive: true
    }
  });

  await prisma.userRole.upsert({
    where: { userId_roleId: { userId: admin.id, roleId: adminRole.id } },
    update: {},
    create: { userId: admin.id, roleId: adminRole.id }
  });

  console.log("seed done");
}

main()
  .then(() => prisma.$disconnect())
  .catch(async e => {
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  });