/**
 * Seed default accounts only when the user table is empty.
 *
 * `prisma migrate deploy` creates tables but never seeds rows, so a fresh
 * cloud database has no login account — and /admin/init itself requires a
 * logged-in admin (chicken-and-egg). This script breaks that deadlock at
 * deploy time without ever touching existing passwords: if any user exists
 * it is a no-op; otherwise it runs prisma/seed.ts (admin/admin, viewer/viewer).
 *
 * Usage: npm run seed:if-empty   (cwd must be the app root)
 */
import { spawn } from "child_process";
import path from "path";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

function runSeed(): Promise<void> {
  const isWindows = process.platform === "win32";
  const tsxBin = path.join(
    process.cwd(),
    "node_modules",
    ".bin",
    isWindows ? "tsx.cmd" : "tsx",
  );
  return new Promise<void>((resolve, reject) => {
    const proc = spawn(tsxBin, ["prisma/seed.ts"], {
      cwd: process.cwd(),
      stdio: "inherit",
      shell: isWindows,
    });
    proc.on("error", (err) => reject(new Error(`spawn tsx failed: ${err.message}`)));
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`prisma/seed.ts exited with code ${code}`));
    });
  });
}

async function main(): Promise<void> {
  const count = await prisma.user.count();
  if (count > 0) {
    console.log(`seed-if-empty: ${count} 个账号已存在，跳过（不修改任何密码）`);
    return;
  }
  console.log("seed-if-empty: 用户表为空，执行 prisma/seed.ts 创建默认账号");
  await runSeed();
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (err) => {
    console.error("seed-if-empty failed:", err);
    await prisma.$disconnect();
    process.exit(1);
  });
