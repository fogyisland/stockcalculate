import { spawn } from "child_process";
import path from "path";
import { resolvePythonBin, withNetworkProxyEnv } from "./network-settings-store";

// Phase 7 — thin wrapper around the Python factor_pipeline entry point.
// Mirrors the spawn pattern from job-manager.ts but is used for
// synchronous (per-request) Python calls from API routes that need
// the result inline (e.g. /api/admin/factors/[name] reads daily IC +
// decile + coverage and returns them as JSON).

// Next.js dev server runs with cwd = platform/, but the Python
// scripts and factor_pipeline package live at the repo root. Mirror
// job-manager.ts which uses the same resolution.
const REPO_ROOT = path.resolve(process.cwd(), "..");
const PYTHONPATH_DIR = path.join(REPO_ROOT, "scripts");

export async function runPythonAnalysis(
  args: string[],
  timeoutMs = 90000,
): Promise<string> {
  // Apply the current platform-wide external proxy per invocation so admin
  // changes take effect without a server restart.
  const env = await withNetworkProxyEnv(
    {
      ...process.env,
      PYTHONPATH: PYTHONPATH_DIR,
      // Force UTF-8 on the child's stdout/stderr — on Windows Python
      // defaults to the ANSI code page (cp936) and Chinese output would
      // arrive mojibaked once Node decodes the stream as UTF-8.
      PYTHONIOENCODING: "utf-8",
      PYTHONUTF8: "1",
    },
    "factors",
  );

  return new Promise<string>((resolve, reject) => {
    const proc = spawn(resolvePythonBin(), ["-u", "-m", "factor_pipeline", ...args], {
      cwd: REPO_ROOT,
      env,
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch (err) {
        console.error("[python-bridge] 终止超时分析进程失败:", err);
      }
      finish(() => reject(new Error(`Python analysis timeout after ${timeoutMs}ms`)));
    }, timeoutMs);

    proc.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf-8");
    });
    proc.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf-8");
    });
    proc.on("close", (code) => {
      finish(() => {
        if (code === 0) {
          resolve(stdout);
        } else {
          reject(
            new Error(
              `Python exit ${code}: ${stderr.slice(-500) || stdout.slice(-500)}`,
            ),
          );
        }
      });
    });
    proc.on("error", (err) => {
      finish(() => reject(err));
    });
  });
}
