/**
 * Shared types for the realtime quote daemon management UI/API.
 * Kept framework-free so both server code and client components can import it.
 */

export type DaemonHealthLevel =
  | "healthy"
  | "idle"
  | "degraded"
  | "unhealthy"
  | "disabled";

export type DaemonProcessState =
  | "stopped"
  | "starting"
  | "running"
  | "restarting"
  | "error";

export interface RealtimeDaemonConfig {
  /** Master switch: whether the managed daemon process should be running. */
  enabled: boolean;
  /** Polling interval in seconds (1-60). */
  pollIntervalSeconds: number;
  /** Only poll akshare during A-share trading hours. */
  tradeSessionOnly: boolean;
  /** Restart automatically after crashes / unhealthy states. */
  autoRestart: boolean;
  /** Delay before an automatic restart, in seconds (1-60). */
  restartDelaySeconds: number;
  /**
   * Optional per-daemon proxy override (three-row config: username / password /
   * server URL). Empty proxyUrl = inherit the global external proxy. The
   * effective STOCK_PROXY_URL is composed from these three fields, so legacy
   * data that embedded credentials in the URL is split on load.
   */
  proxyUsername: string;
  /** Optional proxy authentication password (only valid with proxyUsername). */
  proxyPassword: string;
  /** Proxy server URL without credentials, e.g. http://127.0.0.1:10808. */
  proxyUrl: string;
}

export const DEFAULT_REALTIME_DAEMON_CONFIG: RealtimeDaemonConfig = {
  enabled: true,
  pollIntervalSeconds: 3,
  tradeSessionOnly: true,
  autoRestart: true,
  restartDelaySeconds: 10,
  proxyUsername: "",
  proxyPassword: "",
  proxyUrl: "",
};

/** Stats reported by one running daemon process (reset on process restart). */
export interface DaemonRunStats {
  startedAt: number | null;
  pollTotal: number;
  pollSuccess: number;
  pollFailure: number;
  consecutiveFailures: number;
  retryTotal: number;
  updateMessages: number;
  codesPushed: number;
  lastPollAt: number | null;
  lastSuccessAt: number | null;
  lastUpdateAt: number | null;
  lastError: string | null;
  lastErrorAt: number | null;
  subscriptionCount: number;
  clientCount: number;
  trading: boolean;
  pollIntervalSeconds: number;
  tradeSessionOnly: boolean;
}

/** Cumulative counters across daemon process restarts. */
export interface DaemonLifetimeStats {
  pollTotal: number;
  pollSuccess: number;
  pollFailure: number;
  retryTotal: number;
  updateMessages: number;
  codesPushed: number;
  runningSeconds: number;
  restarts: number;
  crashes: number;
}

export interface DaemonHealth {
  level: DaemonHealthLevel;
  reasons: string[];
  checkedAt: number;
}

export interface DaemonBridgeInfo {
  connected: boolean;
  connectedSince: number | null;
  url: string;
}

export interface DaemonRuntimeTelemetry {
  bridge: DaemonBridgeInfo;
  runStats: DaemonRunStats | null;
  runStatsAt: number | null;
}

export interface RealtimeDaemonStatus {
  config: RealtimeDaemonConfig;
  process: {
    state: DaemonProcessState;
    pid: number | null;
    startedAt: number | null;
    uptimeSeconds: number | null;
    lastExitCode: number | null;
    lastExitSignal: string | null;
    lastExitAt: number | null;
    logTail: string[];
  };
  bridge: DaemonBridgeInfo;
  trading: boolean;
  run: DaemonRunStats | null;
  lifetime: DaemonLifetimeStats;
  health: DaemonHealth;
}

export type DaemonAction = "start" | "stop" | "restart";
