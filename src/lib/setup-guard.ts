import crypto from "crypto";
import fs from "fs/promises";
import path from "path";
import { APP_ROOT } from "./app-paths";
import { ENV_FILE_PATH, readEnvFile } from "./env-file";

/**
 * 首次部署的 setup 模式守卫。
 *
 * 「初始化向导」允许免登录写 `.env`（含 DATABASE_URL）并触发 `pip install`
 * —— 这两项都等价于代码执行，因此**绝不能**对公网无条件开放。守卫规则：
 *
 *  1. **仅在 setup 模式内可用**：进程内没有 `DATABASE_URL`（首次部署）时才算。
 *     一旦配置生效并重启，setup 模式自动关闭，向导入口消失。
 *  2. **必须持有一次性口令**：进程进入 setup 模式时生成随机口令，
 *     打印到服务端控制台（管理员通过 SSH/面板日志可见），并以 0600 权限写入
 *     应用根的 `.setup-token`。请求必须用常量时间比较校验口令。
 *     每次重启都会重新生成，旧口令随进程一起失效。
 *  3. **写 token 的时机在服务启动时**，不是请求时 —— 避免攻击者抢先触发。
 *
 * 这样即便端口对公网开放，攻击者拿不到 token 就无法写 `.env` 或装依赖。
 * token 不进 git（`.gitignore` 已含 `.setup-token`），也不进部署包。
 */

export const SETUP_TOKEN_PATH = path.join(APP_ROOT, ".setup-token");

let cachedToken: string | null = null;

/** 是否处于 setup 模式（进程内没有可用的 DATABASE_URL）。 */
export function isSetupMode(): boolean {
  return !process.env.DATABASE_URL?.trim();
}

/**
 * 取得（或惰性生成）setup token。
 * 只在 setup 模式下生成；非 setup 模式返回 null。
 */
export async function ensureSetupToken(): Promise<string | null> {
  if (!isSetupMode()) return null;
  if (cachedToken) return cachedToken;

  // 每次进入 setup 模式都重新生成（旧口令随进程一起失效），
  // 避免历史日志里泄露过的口令在重启后依然可用。
  const token = crypto.randomBytes(24).toString("hex");
  try {
    await fs.writeFile(SETUP_TOKEN_PATH, `${token}\n`, { encoding: "utf8", mode: 0o600 });
  } catch (err) {
    // 写不进磁盘（例如目录只读）时仍然只在内存里生效，并明确提示运维。
    console.warn("[setup] 无法写入 .setup-token，token 仅本次进程有效：", err);
  }
  cachedToken = token;
  console.log("");
  console.log("========== 首次部署 setup 模式 ==========");
  console.log("检测到 DATABASE_URL 未配置，初始化向导已开启。");
  console.log(`打开 http://<本机或内网地址>:${process.env.PORT ?? 3855}/setup`);
  console.log(`一次性口令：${token}`);
  console.log("（仅本次进程有效；完成配置并重启后向导自动关闭）");
  console.log("========================================");
  console.log("");
  return cachedToken;
}

/** 常量时间比较，避免计时侧信道。 */
export function tokenMatches(provided: string): boolean {
  if (!cachedToken) return false;
  const expected = Buffer.from(cachedToken, "utf8");
  const actual = Buffer.from(provided, "utf8");
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

/** 从请求头取出 token（`x-setup-token`）。 */
export function readTokenFromHeaders(headers: Headers): string | null {
  const raw = headers.get("x-setup-token");
  return raw && raw.trim() ? raw.trim() : null;
}

/**
 * setup 模式下 `.env` 是否已带 DATABASE_URL（用于判断「配置已写好，请重启」）。
 * 进程内尚未加载，但重启后即可生效。
 */
export async function isDatabaseUrlWritten(): Promise<boolean> {
  const snapshot = await readEnvFile();
  return Boolean(snapshot.values.DATABASE_URL?.trim());
}

export { ENV_FILE_PATH };
