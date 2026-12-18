import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { JobManager } from "@/lib/job-manager";
import {
  apiHandler,
  UnauthorizedError,
  ForbiddenError,
  BadRequestError,
} from "@/lib/api-error";

export const runtime = "nodejs";

// Phase 11 T8 + Phase 6 T5 — manual trigger for ``factor_pipeline backtest``.
//
// Dual-perm entry: admin uses ``report:config`` (the original T8 contract),
// users can also trigger their own runs via ``backtest:run`` (Phase 6 product
// page). The OR check is inline because ``requirePermission`` only handles
// AND-of-one; the brief originally spec'd ``hasPermission()`` helpers that
// don't exist in this codebase.
//
// User-supplied params (startDate / endDate / strategy / modelVersion /
// userId) are forwarded into the CollectionJob ``params`` JSON column for
// downstream consumption. The factor_pipeline Python ``backtest`` subcommand
// currently reads active model + 365-day window from ``__main__.py`` (see
// ``scripts/factor_pipeline/__main__.py:124-136``); these new params land in
// the DB now so future T6/T9 work can switch the dispatcher to honour them
// without another API change.
//
// Returns 201 with the new CollectionJob row. Caller polls
// /api/reports/{id}/logs for stdout/stderr; status changes are
// observable via /api/jobs/{id}.
const VALID_STRATEGIES = new Set([
  "topN_5_strong",
  "topN_20_strong",
  "topN_50_strong",
  "threshold_strong",
  "long_short_top10",
]);

// YYYYMMDD / YYYY-MM-DD → ms-since-epoch. Anything else returns NaN and
// we 400 in the caller.
function parseYmdToMs(s: string): number {
  if (!/^\d{8}$|^\d{4}-\d{2}-\d{2}$/.test(s)) return NaN;
  const compact = s.includes("-") ? s.replace(/-/g, "") : s;
  const y = parseInt(compact.slice(0, 4), 10);
  const m = parseInt(compact.slice(4, 6), 10) - 1;
  const d = parseInt(compact.slice(6, 8), 10);
  const t = new Date(y, m, d).getTime();
  // sanity-check: round-tripping the compact form should yield the same
  // y/m/d; this catches invalid dates like 2026-02-31 that Date silently
  // rolls forward.
  const back = new Date(t);
  if (
    back.getFullYear() !== y ||
    back.getMonth() !== m ||
    back.getDate() !== d
  ) {
    return NaN;
  }
  return t;
}

export const POST = apiHandler(async (req: NextRequest) => {
  // Dual-perm: admin (report:config) OR user (backtest:run).
  const user = await getCurrentUser();
  if (!user) throw new UnauthorizedError();
  const hasAdmin = user.permissions.includes("report:config");
  const hasUser = user.permissions.includes("backtest:run");
  if (!hasAdmin && !hasUser) {
    throw new ForbiddenError("missing backtest:run or report:config");
  }

  // Body is optional for admin (T8 didn't read it); users always send it
  // from the product page. Tolerate empty body for backward compat.
  const body = (await req.json().catch(() => null)) as {
    startDate?: string;
    endDate?: string;
    strategy?: string;
    modelVersion?: string;
    userId?: number;
  } | null;

  // Validate strategy whitelist only when caller provided one. Admin
  // calls without a strategy (T8 legacy) skip the check and Python
  // defaults to its own behaviour.
  let strategy: string | undefined;
  if (body?.strategy !== undefined) {
    strategy = body.strategy;
    if (!VALID_STRATEGIES.has(strategy)) {
      throw new BadRequestError(
        `strategy must be one of ${[...VALID_STRATEGIES].join(", ")}`,
      );
    }
  }

  // Validate date range only when caller provided both fields. Both
  // omitted → admin legacy path. endDate - startDate must be ≤ 365 days.
  let startDate: string | undefined;
  let endDate: string | undefined;
  if (body?.startDate !== undefined || body?.endDate !== undefined) {
    startDate = body?.startDate;
    endDate = body?.endDate;
    if (!startDate || !endDate) {
      throw new BadRequestError(
        "startDate and endDate must both be provided",
      );
    }
    const startMs = parseYmdToMs(startDate);
    const endMs = parseYmdToMs(endDate);
    if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
      throw new BadRequestError(
        "startDate / endDate must be YYYYMMDD or YYYY-MM-DD",
      );
    }
    if (endMs < startMs) {
      throw new BadRequestError("endDate must be on or after startDate");
    }
    const days = (endMs - startMs) / 86_400_000;
    if (days > 365) {
      throw new BadRequestError(
        "date range must be <= 365 days",
      );
    }
  }

  // modelVersion: "active" means use the currently active ModelArtifact
  // (resolved by Python). Any other non-empty string is treated as a
  // specific version. Empty / missing → admin legacy, Python picks the
  // active model itself.
  let modelVersion: string | undefined;
  if (body?.modelVersion !== undefined && body.modelVersion !== "") {
    modelVersion = body.modelVersion;
  }

  // userId: only honoured for admin callers. A user invoking their own
  // backtest always gets their own id; we don't trust user-supplied
  // userId even if it's their own (defence-in-depth — the schema column
  // is Int? and Python does ``WHERE userId = ?`` for filtering).
  const userId = hasAdmin ? body?.userId ?? user.id : user.id;

  const job = await JobManager.getInstance().triggerManual("report", {
    type: "factor_pipeline",
    pipelineCmd: "backtest",
    ...(startDate !== undefined ? { startDate } : {}),
    ...(endDate !== undefined ? { endDate } : {}),
    ...(strategy !== undefined ? { strategy } : {}),
    ...(modelVersion !== undefined ? { modelVersion } : {}),
    userId,
  });
  return NextResponse.json({ job }, { status: 201 });
});
