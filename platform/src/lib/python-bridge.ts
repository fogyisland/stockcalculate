import { spawn } from "child_process";
import path from "path";

// Phase 7 — thin wrapper around the Python factor_pipeline entry point.
// Mirrors the spawn pattern from job-manager.ts but is used for
// synchronous (per-request) Python calls from API routes that need
// the result inline (e.g. /api/admin/factors/[name] reads daily IC +
// decile + coverage and returns them as JSON).

// Next.js dev server runs with cwd = platform/, but the Python
// scripts and factor_pipeline package live at the repo root. Mirror
// job-manager.ts:40 which uses the same resolution.
const REPO_ROOT = path.resolve(process.cwd(), "..");
const PYTHONPATH_DIR = path.join(REPO_ROOT, "scripts");
const PYTHON_BIN = process.env.PYTHON_BIN ?? "python";

export async function runPythonAnalysis(
  args: string[],
  timeoutMs = 90000,
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const proc = spawn(
      PYTHON_BIN,
      ["-m", "factor_pipeline", ...args],
      {
        cwd: REPO_ROOT,
        env: { ...process.env, PYTHONPATH: PYTHONPATH_DIR },
      },
    );
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      reject(new Error(`Python analysis timeout after ${timeoutMs}ms`));
    }, timeoutMs);

    proc.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf-8");
    });
    proc.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf-8");
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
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
    proc.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}
