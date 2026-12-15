/**
 * Shared types for platform-wide external network / proxy settings.
 * Kept framework-free so both server routes and client components can import.
 */

export interface NetworkSettings {
  /**
   * Outbound proxy URL shared by data-collection scripts, factor analysis and
   * the realtime daemon (when the daemon has no per-process override).
   * Empty string = inherit the server environment / local auto-detection.
   */
  proxyUrl: string;
}

export const DEFAULT_NETWORK_SETTINGS: NetworkSettings = {
  proxyUrl: "",
};

export interface NetworkSettingsEnvironment {
  /** Proxy inherited from the server process environment, if any. */
  envProxyUrl: string | null;
  /** Resolved Python executable used for data jobs / daemon / proxy test. */
  pythonBin: string;
  /** Per-process proxy configured on the realtime daemon page (overrides global). */
  daemonProxyUrl: string | null;
}

export interface NetworkProxyTestResult {
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  output: string;
  proxyUrl: string;
  testedAt: number;
}
