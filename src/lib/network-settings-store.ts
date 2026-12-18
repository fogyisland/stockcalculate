/**
 * Node-side persistence + process env helpers for the platform external proxy.
 *
 * Settings live in <repo>/data/settings/network.json (data/ is gitignored) and
 * are re-read per spawn so changes apply to every subsequently started Python
 * job without a server restart. No in-process cache is kept on purpose: server
 * and Next route bundles may hold separate module instances, so reading the
 * tiny JSON file keeps them coherent.
 */
import { spawn } from "child_process";
import { promises as fs, readFileSync } from "fs";
import path from "path";
import {
  maskProxyUrl,
  normalizeNetworkSettings,
  resolveGlobalProxyUrl,
  resolveProxyForScope,
} from "./network-settings-logic";
import { APP_ROOT, DATA_DIR } from "./app-paths";
import {
  type NetworkProxyTestResult,
  type NetworkSettings,
  type ProxyScopeKey,
} from "./network-settings-types";

const REPO_ROOT = APP_ROOT;
const SETTINGS_DIR = path.join(DATA_DIR, "settings");
const SETTINGS_PATH = path.join(SETTINGS_DIR, "network.json");
const TEST_TIMEOUT_MS = 30_000;
const TEST_OUTPUT_MAX = 4_000;

function isErrnoException(err: unknown): err is NodeJS.ErrnoException {
  return err instanceof Error && "code" in err;
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function resolvePythonBin(): string {
  return process.env.PYTHON_BIN?.trim() || "python";
}

export function getNetworkSettingsPath(): string {
  return SETTINGS_PATH;
}

/** Read persisted settings; missing/corrupt files fall back to defaults safely. */
export async function getNetworkSettings(): Promise<NetworkSettings> {
  try {
    const raw = await fs.readFile(SETTINGS_PATH, "utf-8");
    return normalizeNetworkSettings(JSON.parse(raw) as unknown);
  } catch (err) {
    if (isErrnoException(err) && err.code === "ENOENT") {
      return normalizeNetworkSettings(null);
    }
    console.error("[network-settings] 读取全局代理配置失败，使用默认值:", err);
    return normalizeNetworkSettings(null);
  }
}

/**
 * Synchronous variant for call sites that cannot await (e.g. daemon spawn).
 * The file is tiny and only read on process start / config changes.
 */
export function getNetworkSettingsSync(): NetworkSettings {
  try {
    const raw = readFileSync(SETTINGS_PATH, "utf-8");
    return normalizeNetworkSettings(JSON.parse(raw) as unknown);
  } catch (err) {
    if (isErrnoException(err) && err.code === "ENOENT") {
      return normalizeNetworkSettings(null);
    }
    console.error("[network-settings] 同步读取全局代理配置失败，使用默认值:", err);
    return normalizeNetworkSettings(null);
  }
}

/** Persist settings atomically (write temp file then rename). */
export async function updateNetworkSettings(
  input: NetworkSettings,
): Promise<NetworkSettings> {
  const normalized = normalizeNetworkSettings(input);
  await fs.mkdir(SETTINGS_DIR, { recursive: true });
  const tmpPath = `${SETTINGS_PATH}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.writeFile(tmpPath, JSON.stringify(normalized, null, 2), "utf-8");
    await fs.rename(tmpPath, SETTINGS_PATH);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw new Error(`保存全局代理配置失败: ${describeError(err)}`);
  }
  return normalized;
}

/**
 * Copy base env and inject STOCK_PROXY_URL when a proxy is configured.
 * When disabled, clear inherited proxy variables and set STOCK_PROXY_DISABLE=1
 * so Python's net_proxy.py forces a direct connection.
 */
export function applyProxyEnv(
  baseEnv: NodeJS.ProcessEnv,
  proxyUrl: string,
  enabled = true,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  if (!enabled) {
    delete env.STOCK_PROXY_URL;
    for (const key of [
      "HTTP_PROXY",
      "http_proxy",
      "HTTPS_PROXY",
      "https_proxy",
      "ALL_PROXY",
      "all_proxy",
    ]) {
      delete env[key];
    }
    env.STOCK_PROXY_DISABLE = "1";
    return env;
  }
  const trimmed = proxyUrl.trim();
  if (trimmed.length > 0) {
    env.STOCK_PROXY_URL = trimmed;
    delete env.STOCK_PROXY_DISABLE;
  }
  return env;
}

/**
 * Build child env for a given access category. Unchecked categories are forced
 * direct; checked categories use the saved global proxy or inherit env/detect.
 */
export async function withNetworkProxyEnv(
  baseEnv: NodeJS.ProcessEnv,
  scopeKey: ProxyScopeKey,
): Promise<NodeJS.ProcessEnv> {
  const settings = await getNetworkSettings();
  const runtime = resolveProxyForScope(settings, scopeKey);
  return applyProxyEnv(baseEnv, runtime.proxyUrl, runtime.enabled);
}

/**
 * Verify outbound connectivity through the configured proxy by running
 * `net_proxy.py --check` (HTTP + baostock socket). Never throws; callers get
 * structured output suitable for the admin UI.
 */
export async function testNetworkProxy(
  proxyUrlOverride?: string,
): Promise<NetworkProxyTestResult> {
  const testedAt = Date.now();
  const settings = await getNetworkSettings();
  const proxyUrl =
    proxyUrlOverride === undefined ? resolveGlobalProxyUrl(settings) : proxyUrlOverride.trim();
  const maskedProxyUrl = maskProxyUrl(proxyUrl);
  const env = applyProxyEnv(
    {
      ...process.env,
      PYTHONUNBUFFERED: "1",
      PYTHONIOENCODING: "utf-8",
    },
    proxyUrl,
  );
  const scriptPath = path.join(REPO_ROOT, "net_proxy.py");

  return new Promise<NetworkProxyTestResult>((resolve) => {
    let output = "";
    let settled = false;
    let timedOut = false;
    let timer: NodeJS.Timeout | null = null;

    const append = (chunk: Buffer | string): void => {
      output += chunk.toString();
      if (output.length > TEST_OUTPUT_MAX * 2) {
        output = output.slice(-TEST_OUTPUT_MAX * 2);
      }
    };

    const finish = (ok: boolean, exitCode: number | null): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      const redacted = proxyUrl.length > 0 ? output.split(proxyUrl).join(maskedProxyUrl) : output;
      resolve({
        ok,
        exitCode,
        timedOut,
        durationMs: Date.now() - testedAt,
        output: redacted.trim().slice(-TEST_OUTPUT_MAX),
        proxyUrl: maskedProxyUrl,
        testedAt,
      });
    };

    let proc: ReturnType<typeof spawn>;
    try {
      proc = spawn(resolvePythonBin(), [scriptPath, "--check"], {
        cwd: REPO_ROOT,
        env,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      output = `启动代理检测失败: ${describeError(err)}`;
      finish(false, null);
      return;
    }

    timer = setTimeout(() => {
      timedOut = true;
      try {
        proc.kill();
      } catch (err) {
        console.error("[network-settings] 终止代理检测进程失败:", err);
      }
      const killTimer = setTimeout(() => {
        try {
          proc.kill("SIGKILL");
        } catch {
          // Process may already have exited; the close handler below is authoritative.
        }
      }, 1_500);
      killTimer.unref();
    }, TEST_TIMEOUT_MS);
    timer.unref();

    proc.stdout?.on("data", (chunk: Buffer | string) => append(chunk));
    proc.stderr?.on("data", (chunk: Buffer | string) => append(chunk));
    proc.on("error", (err) => {
      output = `${output}\n${describeError(err)}`.trim();
      finish(false, null);
    });
    proc.on("close", (code) => {
      finish(!timedOut && code === 0, code);
    });
  });
}
