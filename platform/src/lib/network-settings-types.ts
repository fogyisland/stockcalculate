/**
 * Shared types for platform-wide external network / proxy settings.
 * Kept framework-free so both server routes and client components can import.
 */

export type ProxyScopeKey = "collection" | "report" | "factors" | "realtime";

export interface ProxyScope {
  /** stock_list / daily / minute / adjust_factors jobs. */
  collection: boolean;
  /** Report generation jobs. */
  report: boolean;
  /** Factor pipeline analysis invocations. */
  factors: boolean;
  /** Realtime quote daemon when it inherits the global proxy. */
  realtime: boolean;
}

export const PROXY_SCOPE_KEYS: readonly ProxyScopeKey[] = [
  "collection",
  "report",
  "factors",
  "realtime",
];

export const DEFAULT_PROXY_SCOPE: ProxyScope = {
  collection: true,
  report: true,
  factors: true,
  realtime: true,
};

export const PROXY_SCOPE_OPTIONS: ReadonlyArray<{
  key: ProxyScopeKey;
  label: string;
  description: string;
}> = [
  {
    key: "collection",
    label: "数据采集",
    description: "股票列表、日线、分钟线与复权因子下载",
  },
  {
    key: "report",
    label: "报告生成",
    description: "报告生成及报告类任务",
  },
  {
    key: "factors",
    label: "因子分析",
    description: "因子计算、回测与模型分析任务",
  },
  {
    key: "realtime",
    label: "行情守护",
    description: "守护进程继承全局代理时生效（独立代理优先）",
  },
];

export interface NetworkSettings {
  /**
   * Outbound proxy URL shared by data-collection scripts, factor analysis and
   * the realtime daemon (when the daemon has no per-process override).
   * Empty string = inherit the server environment / local auto-detection.
   */
  proxyUrl: string;
  /**
   * Optional proxy authentication username. Empty = no username authentication.
   * Stored separately from proxyUrl and injected into the effective URL only
   * when spawning Python jobs / starting the realtime daemon.
   */
  username: string;
  /** Optional proxy authentication password (only valid when username is set). */
  password: string;
  /** Which access categories are allowed to use the proxy. Unchecked = direct. */
  scope: ProxyScope;
}

export const DEFAULT_NETWORK_SETTINGS: NetworkSettings = {
  proxyUrl: "",
  username: "",
  password: "",
  scope: DEFAULT_PROXY_SCOPE,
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
