/**
 * Lightweight refresh signal for the screener snapshot.
 *
 * Kept free of the DuckDB import on purpose: `job-manager.ts` is loaded from
 * instrumentation (a layer that must not pull native addons), so it only
 * writes this marker file and the next read path triggers the rebuild.
 */
import { promises as fs } from "fs";
import path from "path";

const REPO_ROOT = path.resolve(process.cwd(), "..");

export const SCREENER_SNAPSHOT_SIGNAL_PATH = path.join(
  REPO_ROOT,
  "data",
  "derived",
  "screener_snapshot.refresh-request",
);

export async function requestScreenerSnapshotRefresh(reason: string): Promise<void> {
  await fs.mkdir(path.dirname(SCREENER_SNAPSHOT_SIGNAL_PATH), { recursive: true });
  await fs.writeFile(
    SCREENER_SNAPSHOT_SIGNAL_PATH,
    `${new Date().toISOString()} ${reason}\n`,
    "utf-8",
  );
}
