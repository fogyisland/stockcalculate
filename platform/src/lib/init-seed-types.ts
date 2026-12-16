/**
 * Shared types for the admin database initialization page.
 *
 * Kept free of server-only imports so both the Next.js API route and the
 * client page can import them.
 */

export type SeedStepId =
  | "rbac"
  | "factorCatalog"
  | "modelArtifacts"
  | "stockUniverse"
  | "backtestRuns"
  | "crons"
  | "snapshots";

export interface SeedStepMeta {
  id: SeedStepId;
  title: string;
  description: string;
  source: string;
  expected: number | null;
  available: boolean;
}

export type SeedStepStatus = "done" | "skipped" | "error";

export interface SeedStepOutcome {
  status?: "done" | "skipped";
  inserted: number;
  updated: number;
  skipped: number;
  total: number;
  message: string;
}

export interface SeedStepResult {
  id: SeedStepId;
  title: string;
  status: SeedStepStatus;
  inserted: number;
  updated: number;
  skipped: number;
  total: number;
  durationMs: number;
  message: string;
  error?: string;
}

export interface SeedRunSummary {
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  steps: SeedStepResult[];
}

export interface InitProgress {
  running: boolean;
  startedAt: string | null;
  currentStepId: SeedStepId | null;
  completedSteps: SeedStepResult[];
}

export interface DbTableStatus {
  name: string;
  label: string;
  count: number;
  seedable: boolean;
  source: string;
}

export interface SnapshotRowCounts {
  announcements: number;
  regulatoryEvents: number;
  marketSentiment: number;
  dailyFactors: number;
  total: number;
}

export interface SeedSourcesSummary {
  factorDefinitions: number;
  modelArtifactFiles: string[];
  dailyParquetFiles: number;
  stockListCount: number;
  backtestRuns: number;
  backtestStrategyRows: number;
  snapshotRows: SnapshotRowCounts;
  cronDefinitions: number;
}

export interface InitStatusResponse {
  fetchedAt: string;
  tables: DbTableStatus[];
  tableSummary: {
    total: number;
    nonEmpty: number;
    totalRows: number;
  };
  sources: SeedSourcesSummary;
  steps: SeedStepMeta[];
  progress: InitProgress;
  lastRun: SeedRunSummary | null;
  warnings: string[];
}

export interface InitRunResponse {
  summary: SeedRunSummary;
}
