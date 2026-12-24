/**
 * Node-side manager for the Python realtime quote daemon.
 *
 * Responsibilities:
 *   - Persist daemon config (read live by the Python daemon) and lifetime stats
 *   - Spawn / stop / restart the managed Python process
 *   - Fold per-process run stats reported over WS into lifetime counters
 *   - Automatically judge health from process, bridge and poll stats
 *   - Auto-restart crashed / unhealthy processes when enabled
 *
 * Node-only module: uses child_process / fs / path (declared as webpack
 * externals in next.config.mjs).
 */
import { spawn, type ChildProcess } from "child_process";
import path from "path";
import { promises as fs } from "fs";
import { APP_ROOT, DATA_DIR, SCRIPTS_DIR } from "./app-paths";
import { isTradingTime } from "./is-trading-time";
import {
  proxyRuntimeKey,
  resolveDaemonOverrideProxyUrl,
  resolveDaemonProxyRuntime,
  maskProxyUrl,
} from "./network-settings-logic";
import {
  applyProxyEnv,
  getNetworkSettingsSync,
} from "./network-settings-store";
import {
  emptyLifetimeStats,
  evaluateDaemonHealth,
  foldRunStats,
  normalizeDaemonConfig,
  sanitizeLifetimeStats,
  type RunFoldState,
} from "./realtime-daemon-logic";
import type {
  DaemonAction,
  DaemonBridgeInfo,
  DaemonLifetimeStats,
  DaemonProcessState,
  DaemonRunStats,
  DaemonRuntimeTelemetry,
  RealtimeDaemonConfig,
  RealtimeDaemonStatus,
} from "./realtime-daemon-types";

const LOG_TAIL_MAX = 100;
const SUPERVISOR_INTERVAL_MS = 5_000;
const MAX_CONSECUTIVE_CRASHES = 5;
const STABLE_RUN_MS = 60_000;
const HEALTH_RESTART_COOLDOWN_MS = 60_000;
const PERSIST_DEBOUNCE_MS = 1_500;
const STOP_TIMEOUT_MS = 5_000;
const KILL_TIMEOUT_MS = 2_000;
const DEFAULT_PYTHON_WS_URL = "ws://localhost:8765";

type StopIntent = "stop" | "restart" | "shutdown";

interface PersistedState {
  lifetime: DaemonLifetimeStats;
  lastExit: {
    code: number | null;
    signal: string | null;
    at: number | null;
  };
}

interface ManagerGlobals {
  instance: RealtimeDaemonManager | null;
}

const G = globalThis as unknown as { __realtimeDaemonManager?: ManagerGlobals };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isErrnoException(err: unknown): err is NodeJS.ErrnoException {
  return err instanceof Error && "code" in err;
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export class RealtimeDaemonManager {
  private readonly repoRoot: string;
  private readonly dataDir: string;
  private readonly configPath: string;
  private readonly statePath: string;
  private readonly scriptPath: string;

  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private started = false;
  /**
   * 是否允许 supervisor 自动拉起守护进程。
   *
   * 只有 `start()`（服务启动时判定环境就绪）或管理员的显式动作（启动 / 重启 /
   * 启用）才会置为 true。`ensureReady()` 只做初始化 + 起 supervisor，**不会**置位
   * —— 否则首次部署（环境未就绪）时 supervisor 会把守护进程拉起来并陷入崩溃循环。
   */
  private spawnAllowed = false;

  private config: RealtimeDaemonConfig = normalizeDaemonConfig({});
  private lifetime: DaemonLifetimeStats = emptyLifetimeStats();
  private lastExitCode: number | null = null;
  private lastExitSignal: string | null = null;
  private lastExitAt: number | null = null;

  private proc: ChildProcess | null = null;
  private procGeneration = 0;
  private procStartedAt: number | null = null;
  private spawnedProxyKey = "";
  /** 当前进程实际 spawn 时使用的解释器（用于检测运行期 `PYTHON_BIN` 变更）。 */
  private spawnedPythonBin: string | null = null;
  private state: DaemonProcessState = "stopped";
  private stopIntents = new Map<number, StopIntent>();

  private restartTimer: NodeJS.Timeout | null = null;
  private supervisorTimer: NodeJS.Timeout | null = null;
  private persistTimer: NodeJS.Timeout | null = null;
  private dirtyState = false;

  private consecutiveCrashes = 0;
  private lastHealthRestartAt = 0;
  private supervisorBusy = false;

  private logTail: string[] = [];
  private lineBuffers: { out: string; err: string } = { out: "", err: "" };

  private telemetryProvider: (() => DaemonRuntimeTelemetry) | null = null;
  private foldState: RunFoldState | null = null;
  private lastFoldStartedAt: number | null = null;
  private ignoredStartedAt: number | null = null;
  private lastRunStats: DaemonRunStats | null = null;
  private lastRunStatsAt: number | null = null;

  private mutex: Promise<void> = Promise.resolve();

  private constructor() {
    this.repoRoot = APP_ROOT;
    const dataDirOverride = process.env.REALTIME_DAEMON_DIR?.trim();
    this.dataDir =
      dataDirOverride && dataDirOverride.length > 0
        ? path.resolve(dataDirOverride)
        : path.join(DATA_DIR, "realtime-daemon");
    this.configPath = path.join(this.dataDir, "config.json");
    this.statePath = path.join(this.dataDir, "state.json");
    this.scriptPath = path.join(SCRIPTS_DIR, "realtime_daemon.py");
  }

  /**
   * 守护进程使用的解释器：**每次 spawn 时读取** `PYTHON_BIN`。
   *
   * 初始化向导写完 `.env` 后会把新值应用到当前进程（`src/lib/runtime-env.ts`），
   * 这里不能像以前那样在构造时固定，否则必须重启服务才能生效。
   */
  private get pythonBin(): string {
    return process.env.PYTHON_BIN?.trim() || "python";
  }

  static getInstance(): RealtimeDaemonManager {
    if (!G.__realtimeDaemonManager) {
      G.__realtimeDaemonManager = { instance: null };
    }
    if (!G.__realtimeDaemonManager.instance) {
      G.__realtimeDaemonManager.instance = new RealtimeDaemonManager();
    }
    return G.__realtimeDaemonManager.instance;
  }

  /** Register a telemetry source (the realtime runtime's PythonBridge state). */
  attachTelemetry(provider: () => DaemonRuntimeTelemetry): void {
    this.telemetryProvider = provider;
  }

  /** Load persisted files and start the supervisor + auto-start daemon if enabled. */
  async start(): Promise<void> {
    await this.ensureInitialized();
    this.ensureSupervisor();
    if (this.started) return;
    this.started = true;
    this.spawnAllowed = true;
    await this.runExclusive(async () => {
      if (this.config.enabled && !this.proc && !this.restartTimer) {
        this.spawnProcess("boot");
      }
    });
  }

  /** Ensure config is loaded and the supervisor is running without auto-spawning. */
  async ensureReady(): Promise<void> {
    await this.ensureInitialized();
    this.ensureSupervisor();
  }

  async getStatus(): Promise<RealtimeDaemonStatus> {
    await this.ensureInitialized();
    return this.buildStatus();
  }

  async updateConfig(next: RealtimeDaemonConfig): Promise<RealtimeDaemonStatus> {
    await this.ensureReady();
    await this.runExclusive(async () => {
      const previous = this.config;
      this.config = { ...next };
      try {
        await this.persistConfig();
      } catch (err) {
        this.config = previous;
        throw err;
      }

      if (!next.enabled) {
        await this.stopProcess("stop");
        this.state = "stopped";
        return;
      }

      // 管理员显式启用 —— 允许 supervisor 之后自动拉起 / 重启守护进程。
      this.spawnAllowed = true;

      const wasDisabled = !previous.enabled;
      const globalSettings = getNetworkSettingsSync();
      const proxyChanged =
        proxyRuntimeKey(
          resolveDaemonProxyRuntime(resolveDaemonOverrideProxyUrl(previous), globalSettings),
        ) !==
        proxyRuntimeKey(
          resolveDaemonProxyRuntime(resolveDaemonOverrideProxyUrl(next), globalSettings),
        );
      this.consecutiveCrashes = 0;
      this.lastHealthRestartAt = 0;

      if (!this.proc) {
        if (this.restartTimer) {
          clearTimeout(this.restartTimer);
          this.restartTimer = null;
        }
        if (
          wasDisabled ||
          this.state === "stopped" ||
          this.state === "error" ||
          this.state === "restarting"
        ) {
          this.spawnProcess(proxyChanged ? "config:proxy" : "config:enable");
        }
        return;
      }

      if (proxyChanged) {
        // The proxy is injected into the child process env, so a change needs
        // a restart. Poll interval / trading-session flags are hot reloaded by
        // the Python daemon on every tick.
        await this.stopProcess("restart");
        this.spawnProcess("config:proxy");
      }
    });
    return this.getStatus();
  }

  async performAction(action: DaemonAction): Promise<RealtimeDaemonStatus> {
    await this.ensureReady();
    await this.runExclusive(async () => {
      if (action === "stop") {
        const previous = this.config;
        this.config = { ...this.config, enabled: false };
        try {
          await this.persistConfig();
        } catch (err) {
          this.config = previous;
          throw err;
        }
        await this.stopProcess("stop");
        this.state = "stopped";
        return;
      }

      const previous = this.config;
      this.config = { ...this.config, enabled: true };
      try {
        await this.persistConfig();
      } catch (err) {
        this.config = previous;
        throw err;
      }
      this.consecutiveCrashes = 0;
      this.lastHealthRestartAt = 0;
      // 管理员显式启动 / 重启 —— 允许 supervisor 之后自动拉起守护进程。
      this.spawnAllowed = true;

      if (action === "start") {
        if (this.restartTimer) {
          clearTimeout(this.restartTimer);
          this.restartTimer = null;
        }
        if (!this.proc) this.spawnProcess("action:start");
        return;
      }

      await this.stopProcess("restart");
      this.spawnProcess("action:restart");
    });
    return this.getStatus();
  }

  /**
   * Restart the running daemon when the platform-wide external proxy changed
   * and the daemon is inheriting it (i.e. has no per-daemon override).
   */
  async syncGlobalNetworkProxy(): Promise<{ restarted: boolean }> {
    await this.ensureReady();
    return this.runExclusive(async () => {
      if (!this.proc || !this.config.enabled) return { restarted: false };
      const runtime = resolveDaemonProxyRuntime(
        resolveDaemonOverrideProxyUrl(this.config),
        getNetworkSettingsSync(),
      );
      if (proxyRuntimeKey(runtime) === this.spawnedProxyKey) return { restarted: false };
      await this.stopProcess("restart");
      this.spawnProcess("config:global-proxy");
      return { restarted: true };
    });
  }

  /**
   * 运行期 `PYTHON_BIN` 变更后调用（例如 `/init` 向导第 2 步写入虚拟环境解释器）。
   *
   * `start()` 在守护进程已经启动过时会直接返回，因此单靠它无法让**已在运行**的
   * 守护进程换解释器。这里比较「spawn 时用的解释器」与「当前配置的解释器」，
   * 不一致就重启一次；没在运行（或未启用）时什么都不做 —— 那种情况由
   * `server.ts` 的实时行情闸门重新评估后调用 `start()` 拉起。
   */
  async syncPythonBin(): Promise<{ restarted: boolean }> {
    await this.ensureReady();
    return this.runExclusive(async () => {
      if (!this.proc || !this.config.enabled) return { restarted: false };
      if (this.spawnedPythonBin === this.pythonBin) return { restarted: false };
      this.pushManagerLog(
        `解释器已变更（${this.spawnedPythonBin ?? "?"} → ${this.pythonBin}），重启守护进程`,
      );
      await this.stopProcess("restart");
      this.spawnProcess("config:python-bin");
      return { restarted: true };
    });
  }

  async shutdown(): Promise<void> {
    if (this.supervisorTimer) {
      clearInterval(this.supervisorTimer);
      this.supervisorTimer = null;
    }
    this.started = false;
    if (!this.initialized) return;
    await this.runExclusive(async () => {
      await this.stopProcess("shutdown");
    });
    try {
      await this.flushState(true);
    } catch (err) {
      console.error("[realtime-daemon] 保存运行状态失败:", err);
    }
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    if (!this.initPromise) {
      this.initPromise = this.loadPersisted().catch((err) => {
        this.initPromise = null;
        throw err;
      });
    }
    await this.initPromise;
  }

  private ensureSupervisor(): void {
    if (this.supervisorTimer) return;
    this.supervisorTimer = setInterval(() => {
      void this.supervisorTick().catch((err) => {
        console.error("[realtime-daemon] supervisor tick failed:", err);
      });
    }, SUPERVISOR_INTERVAL_MS);
    this.supervisorTimer.unref();
  }

  private runExclusive<T>(task: () => Promise<T>): Promise<T> {
    const next = this.mutex.then(task, task);
    this.mutex = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async loadPersisted(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });

    let shouldRewriteConfig = false;
    try {
      const raw = await fs.readFile(this.configPath, "utf-8");
      this.config = normalizeDaemonConfig(JSON.parse(raw) as unknown);
    } catch (err) {
      shouldRewriteConfig = true;
      if (!(isErrnoException(err) && err.code === "ENOENT")) {
        console.error("[realtime-daemon] 读取配置失败，使用默认配置:", err);
      }
      this.config = normalizeDaemonConfig({});
    }
    if (shouldRewriteConfig) await this.persistConfig();

    try {
      const raw = await fs.readFile(this.statePath, "utf-8");
      this.applyPersistedState(JSON.parse(raw) as unknown);
    } catch (err) {
      if (!(isErrnoException(err) && err.code === "ENOENT")) {
        console.error("[realtime-daemon] 读取累计状态失败，使用初始统计:", err);
      }
    }

    this.initialized = true;
  }

  private applyPersistedState(raw: unknown): void {
    if (!isRecord(raw)) return;
    this.lifetime = sanitizeLifetimeStats(raw.lifetime);
    if (isRecord(raw.lastExit)) {
      this.lastExitCode = numberOrNull(raw.lastExit.code);
      this.lastExitSignal = stringOrNull(raw.lastExit.signal);
      this.lastExitAt = numberOrNull(raw.lastExit.at);
    }
  }

  private persistedState(): PersistedState {
    return {
      lifetime: { ...this.lifetime },
      lastExit: {
        code: this.lastExitCode,
        signal: this.lastExitSignal,
        at: this.lastExitAt,
      },
    };
  }

  private async writeFileAtomic(filePath: string, content: string): Promise<void> {
    const tmpPath = `${filePath}.tmp`;
    await fs.writeFile(tmpPath, content, "utf-8");
    await fs.rename(tmpPath, filePath);
  }

  private async persistConfig(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });
    await this.writeFileAtomic(this.configPath, JSON.stringify(this.config, null, 2));
  }

  private scheduleStatePersist(): void {
    this.dirtyState = true;
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      void this.flushState().catch((err) => {
        console.error("[realtime-daemon] 定时保存累计统计失败:", err);
      });
    }, PERSIST_DEBOUNCE_MS);
    this.persistTimer.unref();
  }

  private async flushState(force = false): Promise<void> {
    if (!force && !this.dirtyState) return;
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    this.dirtyState = false;
    try {
      await fs.mkdir(this.dataDir, { recursive: true });
      await this.writeFileAtomic(
        this.statePath,
        JSON.stringify(this.persistedState(), null, 2),
      );
    } catch (err) {
      this.dirtyState = true;
      throw err;
    }
  }

  private pushLog(line: string): void {
    const bounded = line.length > 500 ? `${line.slice(0, 500)}…` : line;
    this.logTail.push(bounded);
    if (this.logTail.length > LOG_TAIL_MAX) {
      this.logTail.splice(0, this.logTail.length - LOG_TAIL_MAX);
    }
  }

  private pushManagerLog(message: string): void {
    this.pushLog(message);
    console.log(`[realtime-daemon] ${message}`);
  }

  private appendOutput(chunk: Buffer | string, isErr: boolean): void {
    const key: "out" | "err" = isErr ? "err" : "out";
    const text = this.lineBuffers[key] + chunk.toString();
    const lines = text.split(/\r?\n/);
    this.lineBuffers[key] = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.length === 0) continue;
      this.pushLog(isErr ? `[err] ${trimmed}` : trimmed);
    }
  }

  private flushLineBuffers(): void {
    for (const key of ["out", "err"] as const) {
      const rest = this.lineBuffers[key].trim();
      this.lineBuffers[key] = "";
      if (rest.length > 0) this.pushLog(key === "err" ? `[err] ${rest}` : rest);
    }
  }

  private resolveChildRuntime(): {
    env: NodeJS.ProcessEnv;
    effectiveProxyUrl: string;
    proxyEnabled: boolean;
    proxyKey: string;
  } {
    const runtime = resolveDaemonProxyRuntime(
      resolveDaemonOverrideProxyUrl(this.config),
      getNetworkSettingsSync(),
    );
    const baseEnv: NodeJS.ProcessEnv = {
      ...process.env,
      PYTHONUNBUFFERED: "1",
      PYTHONIOENCODING: "utf-8",
      PYTHONPATH: path.join(this.repoRoot, "scripts"),
      REALTIME_DAEMON_CONFIG: this.configPath,
    };
    return {
      env: applyProxyEnv(baseEnv, runtime.proxyUrl, runtime.enabled),
      effectiveProxyUrl: runtime.enabled ? runtime.proxyUrl : "",
      proxyEnabled: runtime.enabled,
      proxyKey: proxyRuntimeKey(runtime),
    };
  }

  private spawnProcess(reason: string): void {
    if (this.proc) return;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }

    const generation = ++this.procGeneration;
    this.state = "starting";
    this.procStartedAt = null;
    if (this.lastFoldStartedAt !== null) {
      this.ignoredStartedAt = this.lastFoldStartedAt;
    }
    this.foldState = null;
    this.lastFoldStartedAt = null;
    this.lastRunStats = null;
    this.lastRunStatsAt = null;

    this.pushManagerLog(`启动守护进程 (${reason}): ${this.pythonBin} ${this.scriptPath}`);
    const childRuntime = this.resolveChildRuntime();
    if (childRuntime.effectiveProxyUrl.length > 0) {
      this.pushLog(`[manager] 出网代理: ${maskProxyUrl(childRuntime.effectiveProxyUrl)}`);
    } else if (!childRuntime.proxyEnabled) {
      this.pushLog("[manager] 出网代理: 已按访问范围禁用（直连）");
    }

    let child: ChildProcess;
    try {
      child = spawn(this.pythonBin, [this.scriptPath], {
        cwd: this.repoRoot,
        env: childRuntime.env,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      this.state = "error";
      this.lifetime = { ...this.lifetime, crashes: this.lifetime.crashes + 1 };
      this.consecutiveCrashes += 1;
      this.pushManagerLog(`启动失败: ${describeError(err)}`);
      this.scheduleStatePersist();
      this.scheduleAutoRestart();
      return;
    }

    this.proc = child;
    this.spawnedProxyKey = childRuntime.proxyKey;
    this.spawnedPythonBin = this.pythonBin;
    child.stdout?.on("data", (chunk: Buffer | string) => this.appendOutput(chunk, false));
    child.stderr?.on("data", (chunk: Buffer | string) => this.appendOutput(chunk, true));

    child.on("spawn", () => {
      if (this.procGeneration !== generation) return;
      this.state = "running";
      this.procStartedAt = Date.now();
      this.pushManagerLog(`守护进程已启动 (pid=${child.pid ?? "?"}, ${reason})`);
    });

    child.on("error", (err) => {
      console.error("[realtime-daemon] child process error:", err);
      this.pushLog(`[manager] 守护进程错误: ${err.message}`);
    });

    child.on("close", (code, signal) => {
      this.lastExitTask = this.handleProcessExit(generation, code, signal).catch((err) => {
        console.error("[realtime-daemon] 处理进程退出失败:", err);
      });
    });
  }

  private lastExitTask: Promise<void> | null = null;

  private async handleProcessExit(
    generation: number,
    code: number | null,
    signal: NodeJS.Signals | null,
  ): Promise<void> {
    if (generation !== this.procGeneration) return;

    this.flushLineBuffers();
    this.sampleTelemetry();

    const intent = this.stopIntents.get(generation) ?? null;
    this.stopIntents.delete(generation);
    const startedAt = this.procStartedAt;
    const livedMs = startedAt === null ? 0 : Math.max(0, Date.now() - startedAt);

    this.proc = null;
    this.procStartedAt = null;
    this.lastExitCode = code;
    this.lastExitSignal = signal;
    this.lastExitAt = Date.now();
    if (this.lastFoldStartedAt !== null) {
      this.ignoredStartedAt = this.lastFoldStartedAt;
    }

    let finalizeLifetime: DaemonLifetimeStats = { ...this.lifetime };
    if (livedMs > 0) {
      finalizeLifetime = {
        ...finalizeLifetime,
        runningSeconds: finalizeLifetime.runningSeconds + Math.round(livedMs / 1000),
      };
    }
    this.lifetime = finalizeLifetime;

    let shouldAutoRestart = false;
    if (intent !== null || !this.config.enabled) {
      this.state = "stopped";
      this.pushManagerLog(
        `守护进程已退出 (code=${code ?? "null"}, signal=${signal ?? "null"}, ${intent ?? "disabled"})`,
      );
    } else {
      if (livedMs >= STABLE_RUN_MS) this.consecutiveCrashes = 0;
      this.consecutiveCrashes += 1;
      this.lifetime = {
        ...this.lifetime,
        crashes: this.lifetime.crashes + 1,
      };
      const lastLines = this.logTail.slice(-3).join(" | ");
      console.error(
        `[realtime-daemon] 守护进程异常退出 (code=${code ?? "null"}, signal=${signal ?? "null"}): ${lastLines}`,
      );
      this.pushManagerLog(
        `守护进程异常退出 (code=${code ?? "null"}, signal=${signal ?? "null"})`,
      );
      if (
        this.config.autoRestart &&
        this.consecutiveCrashes <= MAX_CONSECUTIVE_CRASHES
      ) {
        this.state = "restarting";
        shouldAutoRestart = true;
      } else {
        this.state = "error";
        this.pushManagerLog(
          this.consecutiveCrashes > MAX_CONSECUTIVE_CRASHES
            ? `连续崩溃 ${this.consecutiveCrashes} 次，已暂停自动重启`
            : "未开启自动重启，进程保持停止状态",
        );
      }
    }

    try {
      await this.flushState(true);
    } catch (err) {
      console.error("[realtime-daemon] 保存退出状态失败:", err);
    }

    if (shouldAutoRestart) this.scheduleAutoRestart();
  }

  private scheduleAutoRestart(): void {
    if (this.restartTimer) return;
    if (!this.config.enabled || !this.config.autoRestart) return;
    if (this.consecutiveCrashes > MAX_CONSECUTIVE_CRASHES) return;
    const delayMs = Math.max(1, this.config.restartDelaySeconds) * 1000;
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      void this.runExclusive(async () => {
        if (this.config.enabled && !this.proc) {
          this.lifetime = { ...this.lifetime, restarts: this.lifetime.restarts + 1 };
          this.scheduleStatePersist();
          this.spawnProcess("auto-restart");
        }
      }).catch((err) => {
        console.error("[realtime-daemon] 自动重启失败:", err);
      });
    }, delayMs);
    this.restartTimer.unref();
  }

  private async stopProcess(intent: StopIntent): Promise<void> {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    const child = this.proc;
    if (!child) {
      if (intent === "stop" || intent === "shutdown") this.state = "stopped";
      return;
    }

    const generation = this.procGeneration;
    this.stopIntents.set(generation, intent);

    const exited = new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve();
        return;
      }
      child.once("close", () => resolve());
    });

    try {
      child.kill();
    } catch (err) {
      console.error("[realtime-daemon] 发送停止信号失败:", err);
      this.pushLog(`[manager] 停止进程失败: ${describeError(err)}`);
    }

    const timedOut = await Promise.race([
      exited.then(() => false),
      new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(true), STOP_TIMEOUT_MS);
        timer.unref();
      }),
    ]);

    if (timedOut && child.exitCode === null && child.signalCode === null) {
      try {
        child.kill("SIGKILL");
      } catch (err) {
        console.error("[realtime-daemon] 强制结束进程失败:", err);
      }
      await Promise.race([
        exited,
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, KILL_TIMEOUT_MS);
          timer.unref();
        }),
      ]);
    }

    if (this.lastExitTask) await this.lastExitTask;
  }

  private async supervisorTick(): Promise<void> {
    if (this.supervisorBusy) return;
    this.supervisorBusy = true;
    try {
      await this.runExclusive(async () => {
        const status = this.buildStatus();

        if (!this.config.enabled) return;

      // 环境未就绪（server.ts 只调用了 ensureReady）时不允许自动拉起进程。
      if (!this.spawnAllowed) return;

        if (
          !this.proc &&
          !this.restartTimer &&
          this.config.autoRestart &&
          (this.state === "stopped" || this.state === "error") &&
          this.consecutiveCrashes <= MAX_CONSECUTIVE_CRASHES
        ) {
          this.spawnProcess("supervisor");
          return;
        }

        if (this.proc && this.config.autoRestart && this.telemetryProvider) {
          const now = Date.now();
          if (
            status.health.level === "unhealthy" &&
            now - this.lastHealthRestartAt >= HEALTH_RESTART_COOLDOWN_MS
          ) {
            this.lastHealthRestartAt = now;
            this.lifetime = { ...this.lifetime, restarts: this.lifetime.restarts + 1 };
            this.scheduleStatePersist();
            this.pushManagerLog(
              `健康检查未通过（${status.health.reasons.join("；")}），自动重启守护进程`,
            );
            await this.stopProcess("restart");
            this.spawnProcess("health-restart");
          }
        }
      });
    } finally {
      this.supervisorBusy = false;
    }
  }

  private telemetryFallback(): DaemonRuntimeTelemetry {
    const configured = process.env.PYTHON_WS_URL?.trim();
    const url = configured && configured.length > 0 ? configured : DEFAULT_PYTHON_WS_URL;
    return {
      bridge: { connected: false, connectedSince: null, url },
      runStats: null,
      runStatsAt: null,
    };
  }

  private snapshotTelemetry(): DaemonRuntimeTelemetry {
    if (!this.telemetryProvider) return this.telemetryFallback();
    try {
      return this.telemetryProvider();
    } catch (err) {
      console.error("[realtime-daemon] 读取桥接遥测失败:", err);
      return this.telemetryFallback();
    }
  }

  private sampleTelemetry(): void {
    if (!this.telemetryProvider) return;
    const telemetry = this.snapshotTelemetry();
    const run = telemetry.runStats;
    if (!run) return;
    if (this.ignoredStartedAt !== null && run.startedAt === this.ignoredStartedAt) {
      // Stale stats from the previous daemon process before a new one reports.
      return;
    }
    this.ignoredStartedAt = null;

    const folded = foldRunStats(this.lifetime, this.foldState, run);
    this.lifetime = folded.lifetime;
    this.foldState = folded.fold;
    this.lastFoldStartedAt = folded.fold.startedAt;
    this.lastRunStats = run;
    this.lastRunStatsAt = telemetry.runStatsAt;
    if (folded.changed) this.scheduleStatePersist();
  }

  private buildBridgeInfo(): DaemonBridgeInfo {
    return this.snapshotTelemetry().bridge;
  }

  private buildStatus(): RealtimeDaemonStatus {
    this.sampleTelemetry();
    const bridge = this.buildBridgeInfo();
    const now = Date.now();
    const trading = isTradingTime();
    const activeSeconds =
      this.proc && this.procStartedAt !== null
        ? Math.max(0, Math.floor((now - this.procStartedAt) / 1000))
        : 0;
    const lifetime: DaemonLifetimeStats = {
      ...this.lifetime,
      runningSeconds: this.lifetime.runningSeconds + activeSeconds,
    };
    const health = evaluateDaemonHealth({
      config: this.config,
      processState: this.state,
      processStartedAt: this.procStartedAt,
      lastExitCode: this.lastExitCode,
      lastExitSignal: this.lastExitSignal,
      bridgeConnected: bridge.connected,
      run: this.lastRunStats,
      runStatsAt: this.lastRunStatsAt,
      trading,
      consecutiveCrashes: this.consecutiveCrashes,
      now,
    });

    return {
      config: { ...this.config },
      process: {
        state: this.state,
        pid: this.proc?.pid ?? null,
        startedAt: this.procStartedAt,
        uptimeSeconds:
          this.proc && this.procStartedAt !== null
            ? Math.max(0, Math.floor((now - this.procStartedAt) / 1000))
            : null,
        lastExitCode: this.lastExitCode,
        lastExitSignal: this.lastExitSignal,
        lastExitAt: this.lastExitAt,
        logTail: [...this.logTail],
      },
      bridge,
      trading,
      run: this.lastRunStats,
      lifetime,
      health,
    };
  }
}
