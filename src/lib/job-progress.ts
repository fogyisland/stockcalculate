import type { ProgressDir, ProgressInfo } from "@/lib/data-service";

export function progressDirForTask(taskName: string): ProgressDir | null {
  if (taskName === "daily") return "daily";
  if (taskName === "minute") return "minute_5m";
  return null;
}

/** Read each active progress file once, not once per running job. */
export async function loadProgressByDir(
  taskNames: string[],
  reader: (dir: ProgressDir) => Promise<ProgressInfo>,
): Promise<Partial<Record<ProgressDir, ProgressInfo>>> {
  const dirs = new Set<ProgressDir>();
  for (const taskName of taskNames) {
    const dir = progressDirForTask(taskName);
    if (dir) dirs.add(dir);
  }
  const loaded = await Promise.all(
    Array.from(dirs).map(async (dir) => [dir, await reader(dir)] as const),
  );
  return Object.fromEntries(loaded) as Partial<Record<ProgressDir, ProgressInfo>>;
}
