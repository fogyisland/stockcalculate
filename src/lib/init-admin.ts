/**
 * 初始化向导第 3 步：管理员账号。
 *
 * 只建「权限 + 角色 + 角色权限」这套 RBAC 底座（不创建任何默认账号），
 * 然后按用户填写的用户名 / 密码创建管理员。
 *
 * 安全默认：向导创建自定义管理员后，会停用内置的 `admin` / `viewer` 默认账号
 * （它们的口令是公开的 admin/admin、viewer/viewer）。若用户名就填 `admin`，
 * 则直接覆盖它的口令，不再额外停用。
 */
import bcrypt from "bcryptjs";
import { prisma } from "./prisma";
import { PERMISSIONS, ROLES } from "./init-seed-catalog";

export interface AdminInput {
  username: string;
  password: string;
  displayName?: string;
}

const USERNAME_PATTERN = /^[A-Za-z0-9_.-]{3,32}$/;
const PASSWORD_MIN_LENGTH = 8;
/** bcrypt 只取前 72 字节，超长口令会被静默截断；这里显式限制，避免“看起来生效其实被截断”。 */
const PASSWORD_MAX_LENGTH = 72;
const DISPLAY_NAME_MAX_LENGTH = 64;
const BCRYPT_ROUNDS = 10;

export function assertValidAdminInput(input: AdminInput): AdminInput {
  const username = input.username?.trim() ?? "";
  const password = input.password ?? "";
  const displayName = input.displayName?.trim() || undefined;

  if (!USERNAME_PATTERN.test(username)) {
    throw new Error("用户名需为 3–32 位字母、数字、下划线、点或连字符");
  }
  if (password.length < PASSWORD_MIN_LENGTH) {
    throw new Error(`密码至少 ${PASSWORD_MIN_LENGTH} 位`);
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    throw new Error(`密码最多 ${PASSWORD_MAX_LENGTH} 位`);
  }
  if (password === username) {
    throw new Error("密码不能与用户名相同");
  }
  if (displayName && displayName.length > DISPLAY_NAME_MAX_LENGTH) {
    throw new Error(`显示名最多 ${DISPLAY_NAME_MAX_LENGTH} 个字符`);
  }
  return { username, password, displayName };
}

/** 幂等：补齐权限、角色与角色权限（不碰任何用户）。 */
export async function ensureRbacBase(): Promise<void> {
  for (const permission of PERMISSIONS) {
    await prisma.permission.upsert({
      where: { code: permission.code },
      update: { name: permission.name },
      create: { code: permission.code, name: permission.name },
    });
  }

  for (const role of ROLES) {
    const row = await prisma.role.upsert({
      where: { code: role.code },
      update: { name: role.name },
      create: { code: role.code, name: role.name },
    });
    const permissions = await prisma.permission.findMany({
      where: { code: { in: role.permissions } },
      select: { id: true },
    });
    await prisma.rolePermission.deleteMany({ where: { roleId: row.id } });
    await prisma.rolePermission.createMany({
      data: permissions.map((permission) => ({
        roleId: row.id,
        permissionId: permission.id,
      })),
      skipDuplicates: true,
    });
  }
}

export interface AdminCreationResult {
  username: string;
  created: boolean;
  deactivatedDefaults: string[];
}

/** 建管理员（已存在同名用户则覆盖口令并确保启用 + 拥有 admin 角色）。 */
export async function createAdminAccount(
  rawInput: AdminInput,
  onLog: (line: string) => void = () => undefined,
): Promise<AdminCreationResult> {
  const input = assertValidAdminInput(rawInput);

  onLog("[admin] 补齐权限与角色…");
  await ensureRbacBase();

  const adminRole = await prisma.role.findUnique({ where: { code: "admin" } });
  if (!adminRole) throw new Error("admin 角色创建失败，请重试");

  const existing = await prisma.user.findUnique({ where: { username: input.username } });
  const passwordHash = await bcrypt.hash(input.password, BCRYPT_ROUNDS);
  const user = await prisma.user.upsert({
    where: { username: input.username },
    update: {
      passwordHash,
      isActive: true,
      ...(input.displayName ? { displayName: input.displayName } : {}),
    },
    create: {
      username: input.username,
      passwordHash,
      displayName: input.displayName ?? "系统管理员",
      isActive: true,
    },
  });
  await prisma.userRole.upsert({
    where: { userId_roleId: { userId: user.id, roleId: adminRole.id } },
    update: {},
    create: { userId: user.id, roleId: adminRole.id },
  });
  onLog(
    existing
      ? `[admin] 已更新账号 ${input.username} 的口令并授予管理员角色`
      : `[admin] 已创建管理员账号 ${input.username}`,
  );

  // 停用口令公开的内置账号（admin 已被自定义账号覆盖时除外）。
  const defaults = ["admin", "viewer"].filter((name) => name !== input.username);
  const deactivatedDefaults: string[] = [];
  for (const name of defaults) {
    const row = await prisma.user.findUnique({ where: { username: name } });
    if (row && row.isActive) {
      await prisma.user.update({ where: { id: row.id }, data: { isActive: false } });
      deactivatedDefaults.push(name);
    }
  }
  if (deactivatedDefaults.length > 0) {
    onLog(`[admin] 已停用内置默认账号：${deactivatedDefaults.join("、")}（口令公开）`);
  }

  return { username: input.username, created: !existing, deactivatedDefaults };
}
