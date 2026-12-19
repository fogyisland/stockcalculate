/**
 * 实时行情（Python 守护进程 + WS 桥接）的**启动前置闸门**。
 *
 * 背景：守护进程由 `PYTHON_BIN`（默认 `python`）拉起 `scripts/realtime_daemon.py`，
 * 依赖 akshare / websockets 等第三方包。首次部署时虚拟环境还没建好、依赖还没装，
 * 若照常启动，只会得到「进程反复崩溃 + `[python-bridge] connect ECONNREFUSED
 * 127.0.0.1:8765` 刷屏」——既噪音又掩盖真实问题。
 *
 * 因此规则是：**环境没就绪就不启动守护进程、也不连接 Python 桥接**；等虚拟环境
 * 与依赖装好、服务重启之后再启动。
 *
 * 这里只做「只读探测」，不产生任何副作用（不建 venv、不装包、不写文件）。
 */
import { findMissingModules } from "./env-setup";

export interface RealtimeEnvGate {
  /** 是否允许启动守护进程 / 连接桥接。 */
  ready: boolean;
  /** 守护进程实际会使用的解释器（与 realtime-daemon-manager 保持同一套解析）。 */
  pythonBin: string;
  /** 探测到的缺失依赖（ready 为 true 时为空数组）。 */
  missingModules: string[];
  /** 未就绪时给运维看的原因（ready 为 true 时为空串）。 */
  reason: string;
}

const AUTOSTART_OFF = new Set(["0", "false", "off", "no"]);

/**
 * 是否通过环境变量显式关闭自动启动（`REALTIME_AUTOSTART=0|false|off|no`）。
 * 只影响「开机自动启动」，不影响管理员在页面上手动启动。
 */
export function isRealtimeAutostartDisabled(): boolean {
  const raw = process.env.REALTIME_AUTOSTART?.trim().toLowerCase();
  return Boolean(raw) && AUTOSTART_OFF.has(raw as string);
}

/**
 * 守护进程使用的解释器。
 * 必须与 `RealtimeDaemonManager` 构造函数里的解析方式完全一致，否则闸门会误判。
 */
export function resolveDaemonPythonBin(): string {
  return process.env.PYTHON_BIN?.trim() || "python";
}

/**
 * 探测实时行情所需环境是否就绪。
 *
 * 判定标准：解释器可执行，且自检所需的关键依赖（akshare / websockets / pandas …）
 * 全部可被 `importlib.util.find_spec` 找到 —— `find_spec` 只定位模块、不执行模块体，
 * 因此探测很快（通常 < 1s），不会在启动时拖慢服务。
 */
export async function checkRealtimeEnv(): Promise<RealtimeEnvGate> {
  const pythonBin = resolveDaemonPythonBin();
  const missing = await findMissingModules(pythonBin);

  if (missing === null) {
    return {
      ready: false,
      pythonBin,
      missingModules: [],
      reason: `无法执行解释器 ${pythonBin}（未安装、不在 PATH，或不是可用的 Python）`,
    };
  }
  if (missing.length > 0) {
    return {
      ready: false,
      pythonBin,
      missingModules: missing,
      reason: `解释器 ${pythonBin} 缺少依赖：${missing.join("、")}`,
    };
  }
  return { ready: true, pythonBin, missingModules: [], reason: "" };
}

/** 未就绪时统一给运维的修复指引。 */
export function realtimeEnvHint(): string {
  return (
    "请先完成环境初始化（页面 /setup，或服务器上执行 npm run setup），" +
    "写入 PYTHON_BIN 后重启服务，再启动实时行情。"
  );
}
