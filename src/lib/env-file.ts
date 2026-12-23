import { constants as fsConstants } from "fs";
import fs from "fs/promises";
import path from "path";
import { APP_ROOT } from "./app-paths";

/**
 * `.env` 读写工具。
 *
 * 部署包**不携带** `.env`（含数据库口令），服务器首次启动必须自建。管理后台的
 * 「环境初始化」页面需要把 `PYTHON_BIN` 写进去，因此这里提供「只改指定键、
 * 其余原样保留」的更新能力：注释、顺序、其它变量一律不动，写入走临时文件 +
 * rename，保证原子性（中途失败不会留下半截文件）。
 */

/** 应用根下的 `.env` 绝对路径。 */
export const ENV_FILE_PATH = path.join(APP_ROOT, ".env");

export interface EnvFileSnapshot {
  exists: boolean;
  /** 文件原始内容（不存在时为空串）。 */
  content: string;
  /** 解析出的键值（不含注释；重复键取最后一次出现）。 */
  values: Record<string, string>;
}

const ENV_LINE_PATTERN = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/;

/** 去掉包裹的引号，并还原常见转义。 */
function unquote(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      const inner = trimmed.slice(1, -1);
      return first === '"' ? inner.replace(/\\n/g, "\n").replace(/\\"/g, '"') : inner;
    }
  }
  return trimmed;
}

/** 需要加引号的值（含空白、`#`、引号或为空）。 */
function needsQuotes(value: string): boolean {
  return value === "" || /[\s#"']/.test(value);
}

function quote(value: string): string {
  const escaped = value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
  return `"${escaped}"`;
}

function formatValue(value: string): string {
  return needsQuotes(value) ? quote(value) : value;
}

function parseEnvContent(content: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of content.split(/\r?\n/)) {
    const match = ENV_LINE_PATTERN.exec(line);
    if (!match) continue;
    const key = match[1];
    // 行尾注释（`KEY=value # comment`）只对未加引号的值生效，这里不做剥离：
    // 加引号的值原样保留，未加引号的值以第一个 `#` 之前的部分为准。
    const rawValue = match[2];
    const hashIndex = rawValue.indexOf("#");
    const withoutComment =
      rawValue.trimStart().startsWith('"') || rawValue.trimStart().startsWith("'")
        ? rawValue
        : hashIndex >= 0
          ? rawValue.slice(0, hashIndex)
          : rawValue;
    values[key] = unquote(withoutComment);
  }
  return values;
}

/** 读取 `.env`（不存在不报错，`exists=false`）。 */
export async function readEnvFile(filePath: string = ENV_FILE_PATH): Promise<EnvFileSnapshot> {
  try {
    const content = await fs.readFile(filePath, "utf8");
    return { exists: true, content, values: parseEnvContent(content) };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { exists: false, content: "", values: {} };
    }
    throw err;
  }
}

/** Windows 下 rename 可能因其它进程（网盘 / 杀软 / 编辑器）瞬时持有目标文件而报这些错误，重试即可。 */
const TRANSIENT_RENAME_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
const RENAME_ATTEMPTS = 5;
const RENAME_BACKOFF_MS = 60;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    // 不阻塞进程退出（纯等待，无句柄泄漏）
    timer.unref?.();
  });
}

/** rename 临时文件到目标；遇到瞬时占用按退避重试，其它错误直接抛出。 */
async function renameWithRetry(fromPath: string, toPath: string): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= RENAME_ATTEMPTS; attempt += 1) {
    try {
      await fs.rename(fromPath, toPath);
      return;
    } catch (err) {
      lastError = err;
      const code = (err as NodeJS.ErrnoException).code ?? "";
      if (!TRANSIENT_RENAME_CODES.has(code) || attempt === RENAME_ATTEMPTS) break;
      await sleep(RENAME_BACKOFF_MS * attempt);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/**
 * 更新（或追加）若干键值，保留文件中的注释、顺序与其它变量。
 *
 * 原子写：先写同目录临时文件再 `rename`（瞬时占用会重试）。失败时原文件保持不变。
 */
export async function upsertEnvVars(
  vars: Record<string, string>,
  filePath: string = ENV_FILE_PATH,
): Promise<void> {
  const snapshot = await readEnvFile(filePath);
  const pending = new Map(Object.entries(vars));
  const lines = snapshot.content.length > 0 ? snapshot.content.split(/\r?\n/) : [];

  const updated = lines.map((line) => {
    const match = ENV_LINE_PATTERN.exec(line);
    if (!match) return line;
    const key = match[1];
    if (!pending.has(key)) return line;
    const value = pending.get(key) as string;
    pending.delete(key);
    return `${key}=${formatValue(value)}`;
  });

  // 去掉末尾可能存在的空行，保证追加的键从新行开始。
  while (updated.length > 0 && updated[updated.length - 1].trim() === "") {
    updated.pop();
  }
  for (const [key, value] of pending) {
    updated.push(`${key}=${formatValue(value)}`);
  }

  const nextContent = `${updated.join("\n")}\n`;
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  try {
    await fs.writeFile(tempPath, nextContent, { encoding: "utf8", mode: 0o600 });
    await renameWithRetry(tempPath, filePath);
  } catch (err) {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

/** `.env` 是否可写（供自检展示「权限不足」提示）。 */
export async function isEnvFileWritable(filePath: string = ENV_FILE_PATH): Promise<boolean> {
  try {
    await fs.access(path.dirname(filePath), fsConstants.W_OK);
    const exists = await fs
      .stat(filePath)
      .then(() => true)
      .catch(() => false);
    if (exists) {
      await fs.access(filePath, fsConstants.W_OK);
    }
    return true;
  } catch {
    return false;
  }
}
