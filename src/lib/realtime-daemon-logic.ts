/**
 * Pure logic for the realtime quote daemon manager: config sanitizing,
 * cumulative stats folding and health judgment. No Node built-ins here so it
 * can be unit-tested and reused freely.
 */
import {
  DEFAULT_REALTIME_DAEMON_CONFIG,
  type DaemonHealth,
  type DaemonLifetimeStats,
  type DaemonProcessState,
  type DaemonRunStats,
  type RealtimeDaemonConfig,
} from "./realtime-daemon-types";

export const MIN_POLL_INTERVAL_SECONDS = 1;
export const MAX_POLL_INTERVAL_SECONDS = 60;
export const MIN_RESTART_DELAY_SECONDS = 1;
export const MAX_RESTART_DELAY_SECONDS = 60;
export const MAX_PROXY_URL_LENGTH = 300;
export const MAX_PROXY_USERNAME_LENGTH = 200;
export const MAX_PROXY_PASSWORD_LENGTH = 300;

const PROXY_SCHEMES = new Set(["http", "https", "socks4", "socks4a", "socks5", "socks5h"]);
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;

interface SplitProxyUrl {
  /** Proxy URL without embedded userinfo (scheme://host:port). */
  proxyUrl: string;
  username: string;
  password: string;
}

function safeDecodeComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Three-row proxy config: credentials are stored in dedicated fields, but a
 * legacy URL with embedded `user:pass@` is still accepted and split out.
 */
function splitUrlCredentials(rawUrl: string): SplitProxyUrl {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) return { proxyUrl: "", username: "", password: "" };
  try {
    const url = new URL(trimmed);
    if (url.username.length === 0 && url.password.length === 0) {
      return { proxyUrl: trimmed, username: "", password: "" };
    }
    const scheme = url.protocol.replace(/:$/, "").toLowerCase();
    return {
      proxyUrl: `${scheme}://${url.host}`,
      username: safeDecodeComponent(url.username),
      password: safeDecodeComponent(url.password),
    };
  } catch {
    return { proxyUrl: trimmed, username: "", password: "" };
  }
}

function validateProxyUsername(raw: string): string | null {
  if (raw.length > MAX_PROXY_USERNAME_LENGTH) {
    return `代理用户名长度不能超过 ${MAX_PROXY_USERNAME_LENGTH} 个字符`;
  }
  if (CONTROL_CHAR_PATTERN.test(raw)) return "代理用户名不能包含控制字符";
  return null;
}

function validateProxyPassword(raw: string): string | null {
  if (raw.length > MAX_PROXY_PASSWORD_LENGTH) {
    return `代理密码长度不能超过 ${MAX_PROXY_PASSWORD_LENGTH} 个字符`;
  }
  if (CONTROL_CHAR_PATTERN.test(raw)) return "代理密码不能包含控制字符";
  return null;
}

/** Resolve the three proxy fields into the validated triplet, or an error message. */
function resolveCredentialFields(
  rawUsername: unknown,
  rawPassword: unknown,
  embedded: { username: string; password: string },
): { ok: true; username: string; password: string } | { ok: false; error: string } {
  if (rawUsername !== undefined && rawUsername !== null && typeof rawUsername !== "string") {
    return { ok: false, error: "proxyUsername 必须是字符串" };
  }
  if (rawPassword !== undefined && rawPassword !== null && typeof rawPassword !== "string") {
    return { ok: false, error: "proxyPassword 必须是字符串" };
  }
  let username = typeof rawUsername === "string" ? rawUsername.trim() : "";
  let password = typeof rawPassword === "string" ? rawPassword : "";
  const userError = validateProxyUsername(username);
  if (userError !== null) return { ok: false, error: userError };
  const passError = validateProxyPassword(password);
  if (passError !== null) return { ok: false, error: passError };

  // Legacy: credentials pasted inside the URL, dedicated fields empty.
  if (username.length === 0 && password.length === 0 && (embedded.username || embedded.password)) {
    const embeddedUser = embedded.username.trim();
    const embeddedUserError = validateProxyUsername(embeddedUser);
    if (embeddedUserError !== null) return { ok: false, error: embeddedUserError };
    const embeddedPassError = validateProxyPassword(embedded.password);
    if (embeddedPassError !== null) return { ok: false, error: embeddedPassError };
    username = embeddedUser;
    password = embedded.password;
  }
  return { ok: true, username, password };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return null;
}

function nonNegInt(value: unknown, fallback: number): number {
  const num = toFiniteNumber(value);
  if (num === null || num < 0) return fallback;
  return Math.floor(num);
}

function numberOrNull(value: unknown): number | null {
  const num = toFiniteNumber(value);
  return num === null ? null : num;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** Returns null when the proxy URL is valid (or empty), otherwise a message. */
export function validateProxyUrl(raw: string): string | null {
  const text = raw.trim();
  if (text.length === 0) return null;
  if (text.length > MAX_PROXY_URL_LENGTH) {
    return `代理地址长度不能超过 ${MAX_PROXY_URL_LENGTH} 个字符`;
  }
  if (!text.includes("://")) {
    return "代理地址必须包含协议与端口，例如 http://127.0.0.1:10808";
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return "代理地址格式不正确";
  }
  const scheme = url.protocol.replace(/:$/, "").toLowerCase();
  if (!PROXY_SCHEMES.has(scheme)) {
    return "代理协议仅支持 http / https / socks4 / socks5";
  }
  if (!url.hostname) return "代理地址缺少主机名";
  if (!url.port) return "代理地址必须显式指定端口";
  if ((url.pathname && url.pathname !== "/") || url.search || url.hash) {
    return "代理地址不能包含路径、查询参数或锚点";
  }
  return null;
}

/** Lenient sanitizing for persisted config: invalid values fall back to defaults. */
export function normalizeDaemonConfig(raw: unknown): RealtimeDaemonConfig {
  const out: RealtimeDaemonConfig = { ...DEFAULT_REALTIME_DAEMON_CONFIG };
  if (!isRecord(raw)) return out;

  if (typeof raw.enabled === "boolean") out.enabled = raw.enabled;
  const interval = toFiniteNumber(raw.pollIntervalSeconds);
  if (interval !== null) {
    out.pollIntervalSeconds = round2(
      clamp(interval, MIN_POLL_INTERVAL_SECONDS, MAX_POLL_INTERVAL_SECONDS),
    );
  }
  if (typeof raw.tradeSessionOnly === "boolean") {
    out.tradeSessionOnly = raw.tradeSessionOnly;
  }
  if (typeof raw.autoRestart === "boolean") out.autoRestart = raw.autoRestart;
  const restartDelay = toFiniteNumber(raw.restartDelaySeconds);
  if (restartDelay !== null) {
    out.restartDelaySeconds = round2(
      clamp(restartDelay, MIN_RESTART_DELAY_SECONDS, MAX_RESTART_DELAY_SECONDS),
    );
  }
  if (typeof raw.proxyUrl === "string") {
    const trimmed = raw.proxyUrl.trim();
    const error = validateProxyUrl(trimmed);
    if (error === null && trimmed.length <= MAX_PROXY_URL_LENGTH) {
      const split = splitUrlCredentials(trimmed);
      const baseError = validateProxyUrl(split.proxyUrl);
      if (baseError === null) {
        out.proxyUrl = split.proxyUrl;
        const creds = resolveCredentialFields(
          raw.proxyUsername,
          raw.proxyPassword,
          { username: split.username, password: split.password },
        );
        if (creds.ok) {
          out.proxyUsername = creds.username;
          // Lenient load: a password without a username is simply dropped.
          out.proxyPassword = creds.username.length > 0 ? creds.password : "";
        } else {
          out.proxyUrl = "";
        }
      }
    }
  }
  return out;
}

/** Strict validation for config submitted from the admin UI/API. */
export function validateDaemonConfigInput(
  raw: unknown,
): { ok: true; value: RealtimeDaemonConfig } | { ok: false; error: string } {
  if (!isRecord(raw)) return { ok: false, error: "请求体必须是 JSON 对象" };

  const {
    enabled,
    pollIntervalSeconds,
    tradeSessionOnly,
    autoRestart,
    restartDelaySeconds,
    proxyUrl,
    proxyUsername,
    proxyPassword,
  } = raw;

  if (typeof enabled !== "boolean") return { ok: false, error: "enabled 必须是布尔值" };

  if (
    typeof pollIntervalSeconds !== "number" ||
    !Number.isFinite(pollIntervalSeconds) ||
    pollIntervalSeconds < MIN_POLL_INTERVAL_SECONDS ||
    pollIntervalSeconds > MAX_POLL_INTERVAL_SECONDS
  ) {
    return {
      ok: false,
      error: `轮询间隔必须在 ${MIN_POLL_INTERVAL_SECONDS}-${MAX_POLL_INTERVAL_SECONDS} 秒之间`,
    };
  }

  if (typeof tradeSessionOnly !== "boolean") {
    return { ok: false, error: "tradeSessionOnly 必须是布尔值" };
  }
  if (typeof autoRestart !== "boolean") {
    return { ok: false, error: "autoRestart 必须是布尔值" };
  }

  if (
    typeof restartDelaySeconds !== "number" ||
    !Number.isFinite(restartDelaySeconds) ||
    restartDelaySeconds < MIN_RESTART_DELAY_SECONDS ||
    restartDelaySeconds > MAX_RESTART_DELAY_SECONDS
  ) {
    return {
      ok: false,
      error: `重启延迟必须在 ${MIN_RESTART_DELAY_SECONDS}-${MAX_RESTART_DELAY_SECONDS} 秒之间`,
    };
  }

  if (typeof proxyUrl !== "string") return { ok: false, error: "proxyUrl 必须是字符串" };
  const proxyError = validateProxyUrl(proxyUrl);
  if (proxyError !== null) return { ok: false, error: proxyError };

  const split = splitUrlCredentials(proxyUrl);
  const baseError = validateProxyUrl(split.proxyUrl);
  if (baseError !== null) return { ok: false, error: baseError };
  const creds = resolveCredentialFields(proxyUsername, proxyPassword, {
    username: split.username,
    password: split.password,
  });
  if (!creds.ok) return { ok: false, error: creds.error };

  if (split.proxyUrl.length === 0) {
    if (creds.username.length > 0 || creds.password.length > 0) {
      return { ok: false, error: "填写代理用户名或密码前请先填写代理服务器 URL" };
    }
    return {
      ok: true,
      value: {
        enabled,
        pollIntervalSeconds: round2(pollIntervalSeconds),
        tradeSessionOnly,
        autoRestart,
        restartDelaySeconds: round2(restartDelaySeconds),
        proxyUsername: "",
        proxyPassword: "",
        proxyUrl: "",
      },
    };
  }
  if (creds.password.length > 0 && creds.username.length === 0) {
    return { ok: false, error: "填写代理密码时必须同时填写代理用户名" };
  }

  return {
    ok: true,
    value: {
      enabled,
      pollIntervalSeconds: round2(pollIntervalSeconds),
      tradeSessionOnly,
      autoRestart,
      restartDelaySeconds: round2(restartDelaySeconds),
      proxyUsername: creds.username,
      proxyPassword: creds.password,
      proxyUrl: split.proxyUrl,
    },
  };
}

export function emptyLifetimeStats(): DaemonLifetimeStats {
  return {
    pollTotal: 0,
    pollSuccess: 0,
    pollFailure: 0,
    retryTotal: 0,
    updateMessages: 0,
    codesPushed: 0,
    runningSeconds: 0,
    restarts: 0,
    crashes: 0,
  };
}

export function sanitizeLifetimeStats(raw: unknown): DaemonLifetimeStats {
  const base = emptyLifetimeStats();
  if (!isRecord(raw)) return base;
  return {
    pollTotal: nonNegInt(raw.pollTotal, base.pollTotal),
    pollSuccess: nonNegInt(raw.pollSuccess, base.pollSuccess),
    pollFailure: nonNegInt(raw.pollFailure, base.pollFailure),
    retryTotal: nonNegInt(raw.retryTotal, base.retryTotal),
    updateMessages: nonNegInt(raw.updateMessages, base.updateMessages),
    codesPushed: nonNegInt(raw.codesPushed, base.codesPushed),
    runningSeconds: nonNegInt(raw.runningSeconds, base.runningSeconds),
    restarts: nonNegInt(raw.restarts, base.restarts),
    crashes: nonNegInt(raw.crashes, base.crashes),
  };
}

/** Validate a `stats` message coming from the Python daemon. */
export function sanitizeRunStats(raw: unknown): DaemonRunStats | null {
  if (!isRecord(raw)) return null;
  const startedAt = numberOrNull(raw.startedAt);
  const pollIntervalSeconds = toFiniteNumber(raw.pollIntervalSeconds);
  if (typeof raw.trading !== "boolean" || typeof raw.tradeSessionOnly !== "boolean") {
    return null;
  }
  return {
    startedAt,
    pollTotal: nonNegInt(raw.pollTotal, 0),
    pollSuccess: nonNegInt(raw.pollSuccess, 0),
    pollFailure: nonNegInt(raw.pollFailure, 0),
    consecutiveFailures: nonNegInt(raw.consecutiveFailures, 0),
    retryTotal: nonNegInt(raw.retryTotal, 0),
    updateMessages: nonNegInt(raw.updateMessages, 0),
    codesPushed: nonNegInt(raw.codesPushed, 0),
    lastPollAt: numberOrNull(raw.lastPollAt),
    lastSuccessAt: numberOrNull(raw.lastSuccessAt),
    lastUpdateAt: numberOrNull(raw.lastUpdateAt),
    lastError: stringOrNull(raw.lastError),
    lastErrorAt: numberOrNull(raw.lastErrorAt),
    subscriptionCount: nonNegInt(raw.subscriptionCount, 0),
    clientCount: nonNegInt(raw.clientCount, 0),
    trading: raw.trading,
    pollIntervalSeconds:
      pollIntervalSeconds !== null && pollIntervalSeconds > 0
        ? round2(pollIntervalSeconds)
        : DEFAULT_REALTIME_DAEMON_CONFIG.pollIntervalSeconds,
    tradeSessionOnly: raw.tradeSessionOnly,
  };
}

export interface RunFoldState {
  startedAt: number | null;
  pollTotal: number;
  pollSuccess: number;
  pollFailure: number;
  retryTotal: number;
  updateMessages: number;
  codesPushed: number;
}

export interface RunFoldResult {
  lifetime: DaemonLifetimeStats;
  fold: RunFoldState;
  changed: boolean;
}

function foldField(previous: number, current: number): number {
  return current >= previous ? current - previous : 0;
}

/**
 * Fold per-process cumulative counters into lifetime counters.
 * A different `startedAt` means the daemon process restarted, so the fold
 * baseline resets and the new snapshot is added in full.
 */
export function foldRunStats(
  lifetime: DaemonLifetimeStats,
  previous: RunFoldState | null,
  run: DaemonRunStats,
): RunFoldResult {
  const isSameProcess =
    previous !== null && run.startedAt !== null && previous.startedAt === run.startedAt;
  const base: RunFoldState =
    previous !== null && isSameProcess
      ? previous
      : {
        startedAt: run.startedAt,
        pollTotal: 0,
        pollSuccess: 0,
        pollFailure: 0,
        retryTotal: 0,
        updateMessages: 0,
        codesPushed: 0,
      };

  const deltaPollTotal = foldField(base.pollTotal, run.pollTotal);
  const deltaPollSuccess = foldField(base.pollSuccess, run.pollSuccess);
  const deltaPollFailure = foldField(base.pollFailure, run.pollFailure);
  const deltaRetryTotal = foldField(base.retryTotal, run.retryTotal);
  const deltaUpdateMessages = foldField(base.updateMessages, run.updateMessages);
  const deltaCodesPushed = foldField(base.codesPushed, run.codesPushed);

  const changed =
    deltaPollTotal +
      deltaPollSuccess +
      deltaPollFailure +
      deltaRetryTotal +
      deltaUpdateMessages +
      deltaCodesPushed >
    0;

  const nextLifetime: DaemonLifetimeStats = changed
    ? {
        ...lifetime,
        pollTotal: lifetime.pollTotal + deltaPollTotal,
        pollSuccess: lifetime.pollSuccess + deltaPollSuccess,
        pollFailure: lifetime.pollFailure + deltaPollFailure,
        retryTotal: lifetime.retryTotal + deltaRetryTotal,
        updateMessages: lifetime.updateMessages + deltaUpdateMessages,
        codesPushed: lifetime.codesPushed + deltaCodesPushed,
      }
    : { ...lifetime };

  const nextFold: RunFoldState = {
    startedAt: run.startedAt,
    pollTotal: run.pollTotal,
    pollSuccess: run.pollSuccess,
    pollFailure: run.pollFailure,
    retryTotal: run.retryTotal,
    updateMessages: run.updateMessages,
    codesPushed: run.codesPushed,
  };

  return { lifetime: nextLifetime, fold: nextFold, changed };
}

export interface DaemonHealthInput {
  config: RealtimeDaemonConfig;
  processState: DaemonProcessState;
  processStartedAt: number | null;
  lastExitCode: number | null;
  lastExitSignal: string | null;
  bridgeConnected: boolean;
  run: DaemonRunStats | null;
  runStatsAt: number | null;
  trading: boolean;
  consecutiveCrashes: number;
  now?: number;
}

const BRIDGE_START_GRACE_MS = 15_000;
const STATS_START_GRACE_MS = 20_000;
const MIN_STATS_STALE_MS = 30_000;
const MIN_POLL_TIMEOUT_MS = 15_000;

/**
 * Automatically judge daemon health from process state, bridge connectivity,
 * trading session and cumulative poll stats.
 */
export function evaluateDaemonHealth(input: DaemonHealthInput): DaemonHealth {
  const now = input.now ?? Date.now();
  const { config, processState, run } = input;

  if (!config.enabled) {
    return { level: "disabled", reasons: ["后台配置已停用守护进程"], checkedAt: now };
  }

  if (processState === "stopped") {
    return { level: "unhealthy", reasons: ["守护进程未运行"], checkedAt: now };
  }
  if (processState === "error") {
    const suffix =
      input.consecutiveCrashes > 0 ? `（连续 ${input.consecutiveCrashes} 次异常退出）` : "";
    return { level: "unhealthy", reasons: [`守护进程异常退出${suffix}`], checkedAt: now };
  }
  if (processState === "starting" || processState === "restarting") {
    return { level: "degraded", reasons: ["守护进程启动中"], checkedAt: now };
  }

  const uptimeMs = input.processStartedAt === null ? 0 : Math.max(0, now - input.processStartedAt);

  if (!input.bridgeConnected) {
    if (uptimeMs < BRIDGE_START_GRACE_MS) {
      return { level: "degraded", reasons: ["守护进程已启动，等待 Node 桥接连接"], checkedAt: now };
    }
    return { level: "unhealthy", reasons: ["Node 桥接未连接到守护进程"], checkedAt: now };
  }

  if (run === null) {
    if (uptimeMs < STATS_START_GRACE_MS) {
      return { level: "degraded", reasons: ["等待守护进程上报运行统计"], checkedAt: now };
    }
    return { level: "unhealthy", reasons: ["未收到守护进程运行统计"], checkedAt: now };
  }

  if (input.runStatsAt !== null) {
    const staleThreshold = Math.max(
      MIN_STATS_STALE_MS,
      run.pollIntervalSeconds * 3000 + 10_000,
    );
    const ageMs = now - input.runStatsAt;
    if (ageMs > staleThreshold) {
      return {
        level: "unhealthy",
        reasons: [`运行统计已 ${Math.round(ageMs / 1000)} 秒未更新`],
        checkedAt: now,
      };
    }
  }

  if (run.consecutiveFailures >= 3) {
    return {
      level: "degraded",
      reasons: [`连续 ${run.consecutiveFailures} 次轮询失败`],
      checkedAt: now,
    };
  }

  const shouldPoll = run.subscriptionCount > 0 && (input.trading || !run.tradeSessionOnly);

  if (shouldPoll) {
    const intervalMs = Math.max(1000, run.pollIntervalSeconds * 1000);
    const timeoutMs = intervalMs * 3 + MIN_POLL_TIMEOUT_MS;
    const reference = run.lastSuccessAt ?? input.processStartedAt ?? now;
    const ageMs = now - reference;
    if (ageMs > timeoutMs) {
      return {
        level: "degraded",
        reasons: [`轮询已 ${Math.round(ageMs / 1000)} 秒未成功`],
        checkedAt: now,
      };
    }
    return { level: "healthy", reasons: ["交易时段轮询正常，统计持续更新"], checkedAt: now };
  }

  if (!input.trading && run.tradeSessionOnly) {
    return { level: "idle", reasons: ["非交易时段，守护进程自动待机"], checkedAt: now };
  }
  if (run.subscriptionCount === 0) {
    return { level: "idle", reasons: ["当前没有订阅标的，守护进程待机中"], checkedAt: now };
  }
  return { level: "healthy", reasons: ["守护进程运行正常"], checkedAt: now };
}
