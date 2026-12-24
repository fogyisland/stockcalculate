/**
 * Pure validation / normalization for platform-wide external proxy settings.
 * No Node built-ins so it can be unit-tested and imported by client code.
 */
import { MAX_PROXY_URL_LENGTH, validateProxyUrl } from "./realtime-daemon-logic";
import {
  DEFAULT_NETWORK_SETTINGS,
  DEFAULT_PROXY_SCOPE,
  PROXY_SCOPE_KEYS,
  type NetworkSettings,
  type ProxyScope,
  type ProxyScopeKey,
} from "./network-settings-types";

export const MAX_PROXY_USERNAME_LENGTH = 200;
export const MAX_PROXY_PASSWORD_LENGTH = 300;

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasControlChar(value: string): boolean {
  return CONTROL_CHAR_PATTERN.test(value);
}

function safeDecodeComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

interface SplitProxyUrl {
  /** Proxy URL without embedded userinfo (scheme://host:port). */
  proxyUrl: string;
  /** Decoded username embedded in the URL, if any. */
  username: string;
  /** Decoded password embedded in the URL, if any. */
  password: string;
}

/**
 * Accept credentials embedded in a pasted proxy URL (legacy / convenience) and
 * split them out so settings always store a clean host:port URL plus optional
 * username / password fields.
 */
function splitUrlCredentials(rawUrl: string): SplitProxyUrl {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return { proxyUrl: "", username: "", password: "" };
  }
  try {
    const url = new URL(trimmed);
    const rawUsername = url.username;
    const rawPassword = url.password;
    if (rawUsername.length === 0 && rawPassword.length === 0) {
      return { proxyUrl: trimmed, username: "", password: "" };
    }
    const scheme = url.protocol.replace(/:$/, "").toLowerCase();
    return {
      proxyUrl: `${scheme}://${url.host}`,
      username: safeDecodeComponent(rawUsername),
      password: safeDecodeComponent(rawPassword),
    };
  } catch {
    return { proxyUrl: trimmed, username: "", password: "" };
  }
}

function normalizeProxyScope(raw: unknown): ProxyScope {
  if (!isRecord(raw)) return { ...DEFAULT_PROXY_SCOPE };
  const out: ProxyScope = { ...DEFAULT_PROXY_SCOPE };
  for (const key of PROXY_SCOPE_KEYS) {
    if (typeof raw[key] === "boolean") out[key] = raw[key];
  }
  return out;
}

function validateProxyScope(
  raw: unknown,
): { ok: true; value: ProxyScope } | { ok: false; error: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, value: { ...DEFAULT_PROXY_SCOPE } };
  }
  if (!isRecord(raw)) return { ok: false, error: "scope 必须是对象" };
  const out: ProxyScope = { ...DEFAULT_PROXY_SCOPE };
  for (const key of PROXY_SCOPE_KEYS) {
    const value = raw[key];
    if (value === undefined) continue;
    if (typeof value !== "boolean") {
      return { ok: false, error: `scope.${key} 必须是布尔值` };
    }
    out[key] = value;
  }
  return { ok: true, value: out };
}

function validateUsername(raw: unknown): { ok: true; value: string } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: "" };
  if (typeof raw !== "string") return { ok: false, error: "username 必须是字符串" };
  const value = raw.trim();
  if (value.length > MAX_PROXY_USERNAME_LENGTH) {
    return { ok: false, error: `代理用户名长度不能超过 ${MAX_PROXY_USERNAME_LENGTH} 个字符` };
  }
  if (hasControlChar(value)) {
    return { ok: false, error: "代理用户名不能包含控制字符" };
  }
  return { ok: true, value };
}

function validatePassword(raw: unknown): { ok: true; value: string } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: "" };
  if (typeof raw !== "string") return { ok: false, error: "password 必须是字符串" };
  if (raw.length > MAX_PROXY_PASSWORD_LENGTH) {
    return { ok: false, error: `代理密码长度不能超过 ${MAX_PROXY_PASSWORD_LENGTH} 个字符` };
  }
  if (hasControlChar(raw)) {
    return { ok: false, error: "代理密码不能包含控制字符" };
  }
  return { ok: true, value: raw };
}

/** Lenient sanitizing for persisted settings: invalid values fall back to defaults. */
export function normalizeNetworkSettings(raw: unknown): NetworkSettings {
  if (!isRecord(raw) || typeof raw.proxyUrl !== "string") {
    return { ...DEFAULT_NETWORK_SETTINGS, scope: { ...DEFAULT_PROXY_SCOPE } };
  }
  const scope = normalizeProxyScope(raw.scope);
  const trimmed = raw.proxyUrl.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_PROXY_URL_LENGTH) {
    return { proxyUrl: "", username: "", password: "", scope };
  }
  if (validateProxyUrl(trimmed) !== null) {
    return { proxyUrl: "", username: "", password: "", scope };
  }

  const split = splitUrlCredentials(trimmed);
  const usernameCheck = validateUsername(raw.username);
  const passwordCheck = validatePassword(raw.password);
  let username = usernameCheck.ok ? usernameCheck.value : "";
  let password = passwordCheck.ok ? passwordCheck.value : "";

  // Backward compatibility: credentials embedded in an older saved URL (or
  // supplied only via the URL field) are migrated into the dedicated fields
  // unless explicit username/password fields were provided.
  if (username.length === 0 && password.length === 0) {
    const embeddedUser = validateUsername(split.username);
    const embeddedPass = validatePassword(split.password);
    if (embeddedUser.ok) username = embeddedUser.value;
    if (embeddedPass.ok) password = embeddedPass.value;
  }
  if (username.length === 0) password = "";

  return { proxyUrl: split.proxyUrl, username, password, scope };
}

/** Strict validation for settings submitted from the admin UI/API. */
export function validateNetworkSettingsInput(
  raw: unknown,
): { ok: true; value: NetworkSettings } | { ok: false; error: string } {
  if (!isRecord(raw)) return { ok: false, error: "请求体必须是 JSON 对象" };
  if (typeof raw.proxyUrl !== "string") {
    return { ok: false, error: "proxyUrl 必须是字符串" };
  }
  const proxyError = validateProxyUrl(raw.proxyUrl);
  if (proxyError !== null) return { ok: false, error: proxyError };

  const scopeCheck = validateProxyScope(raw.scope);
  if (!scopeCheck.ok) return { ok: false, error: scopeCheck.error };
  const scope = scopeCheck.value;

  const split = splitUrlCredentials(raw.proxyUrl);
  const usernameCheck = validateUsername(raw.username);
  if (!usernameCheck.ok) return { ok: false, error: usernameCheck.error };
  const passwordCheck = validatePassword(raw.password);
  if (!passwordCheck.ok) return { ok: false, error: passwordCheck.error };

  let username = usernameCheck.value;
  let password = passwordCheck.value;

  // Allow credentials embedded in the URL when dedicated fields are empty.
  if (username.length === 0 && password.length === 0 && (split.username || split.password)) {
    const embeddedUser = validateUsername(split.username);
    if (!embeddedUser.ok) return { ok: false, error: embeddedUser.error };
    const embeddedPass = validatePassword(split.password);
    if (!embeddedPass.ok) return { ok: false, error: embeddedPass.error };
    username = embeddedUser.value;
    password = embeddedPass.value;
  }

  if (split.proxyUrl.length === 0) {
    if (username.length > 0 || password.length > 0) {
      return { ok: false, error: "配置代理用户名或密码前请先填写代理地址" };
    }
    return { ok: true, value: { proxyUrl: "", username: "", password: "", scope } };
  }
  if (password.length > 0 && username.length === 0) {
    return { ok: false, error: "填写代理密码时必须同时填写代理用户名" };
  }
  return { ok: true, value: { proxyUrl: split.proxyUrl, username, password, scope } };
}

/**
 * Build the URL handed to Python (net_proxy.py) with optional credentials
 * percent-encoded into the userinfo component.
 */
export function composeProxyUrl(
  proxyUrl: string,
  username: string,
  password: string,
): string {
  const base = proxyUrl.trim();
  if (base.length === 0) return "";
  const cleanUser = username.trim();
  if (cleanUser.length === 0) return base;
  try {
    const url = new URL(base);
    const scheme = url.protocol.replace(/:$/, "");
    const hostPart = url.host;
    const userPart = encodeURIComponent(cleanUser);
    const passPart = password.length > 0 ? `:${encodeURIComponent(password)}` : "";
    return `${scheme}://${userPart}${passPart}@${hostPart}`;
  } catch {
    return base;
  }
}

/** Global effective proxy URL derived from persisted settings. */
export function resolveGlobalProxyUrl(settings: NetworkSettings): string {
  return composeProxyUrl(settings.proxyUrl, settings.username, settings.password);
}

/**
 * Per-daemon override composed from the three-row config (username / password /
 * server URL). Empty string means "no daemon override — inherit global".
 */
export function resolveDaemonOverrideProxyUrl(config: {
  proxyUrl?: string | null;
  proxyUsername?: string | null;
  proxyPassword?: string | null;
}): string {
  const base = (config.proxyUrl ?? "").trim();
  if (base.length === 0) return "";
  return composeProxyUrl(base, config.proxyUsername ?? "", config.proxyPassword ?? "");
}

/** Mask credentials in a proxy URL for display / logs. */
export function maskProxyUrl(proxyUrl: string): string {
  const text = proxyUrl.trim();
  if (text.length === 0) return "";
  try {
    const url = new URL(text);
    if (url.username.length === 0 && url.password.length === 0) return text;
    const scheme = url.protocol.replace(/:$/, "");
    const auth = url.password.length > 0 ? `${url.username}:***` : url.username;
    return `${scheme}://${auth}@${url.host}`;
  } catch {
    return text;
  }
}

export interface ResolvedProxyRuntime {
  /** false = force direct connection (no proxy even if env/auto-detect exists). */
  enabled: boolean;
  /** Effective proxy URL; empty with enabled=true means inherit env / auto-detect. */
  proxyUrl: string;
}

/** Per-category proxy resolution against the global settings + scope toggles. */
export function resolveProxyForScope(
  settings: NetworkSettings,
  scopeKey: ProxyScopeKey,
): ResolvedProxyRuntime {
  if (!settings.scope[scopeKey]) {
    return { enabled: false, proxyUrl: "" };
  }
  return { enabled: true, proxyUrl: resolveGlobalProxyUrl(settings) };
}

/**
 * Realtime daemon proxy: per-daemon override always wins (and implies enabled),
 * otherwise follow the global proxy when the "realtime" scope is checked.
 */
export function resolveDaemonProxyRuntime(
  daemonProxyUrl: string | null | undefined,
  settings: NetworkSettings,
): ResolvedProxyRuntime {
  const daemon = (daemonProxyUrl ?? "").trim();
  if (daemon.length > 0) {
    return { enabled: true, proxyUrl: daemon };
  }
  return resolveProxyForScope(settings, "realtime");
}

/** Stable comparison key for detecting whether a process needs a restart. */
export function proxyRuntimeKey(runtime: ResolvedProxyRuntime): string {
  return runtime.enabled ? `proxy:${runtime.proxyUrl}` : "direct";
}

/**
 * Proxy precedence: daemon-specific override > global external proxy.
 * An empty result means "inherit server environment / auto-detect".
 */
export function resolveEffectiveProxyUrl(
  daemonProxyUrl: string | null | undefined,
  globalProxyUrl: string | null | undefined,
): string {
  const daemon = (daemonProxyUrl ?? "").trim();
  if (daemon.length > 0) return daemon;
  return (globalProxyUrl ?? "").trim();
}
