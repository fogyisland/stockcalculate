/**
 * Pure validation / normalization for platform-wide external proxy settings.
 * No Node built-ins so it can be unit-tested and imported by client code.
 */
import { MAX_PROXY_URL_LENGTH, validateProxyUrl } from "./realtime-daemon-logic";
import {
  DEFAULT_NETWORK_SETTINGS,
  type NetworkSettings,
} from "./network-settings-types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Lenient sanitizing for persisted settings: invalid values fall back to defaults. */
export function normalizeNetworkSettings(raw: unknown): NetworkSettings {
  if (!isRecord(raw) || typeof raw.proxyUrl !== "string") {
    return { ...DEFAULT_NETWORK_SETTINGS };
  }
  const trimmed = raw.proxyUrl.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_PROXY_URL_LENGTH) {
    return { ...DEFAULT_NETWORK_SETTINGS };
  }
  if (validateProxyUrl(trimmed) !== null) {
    return { ...DEFAULT_NETWORK_SETTINGS };
  }
  return { proxyUrl: trimmed };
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
  return { ok: true, value: { proxyUrl: raw.proxyUrl.trim() } };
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
