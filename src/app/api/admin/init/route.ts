import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { apiHandler } from "@/lib/api-error";
import { buildInitStatus, runInitSeed } from "@/lib/init-seed";
import type { InitRunResponse, InitStatusResponse } from "@/lib/init-seed-types";

export const runtime = "nodejs";

// Admin database initialization:
//   GET  → DB table counts, seed source inventory, step metadata, live progress
//   POST → run every seed step (idempotent, single-flight via in-process lock)
export const GET = apiHandler(async (_req: NextRequest) => {
  await requirePermission("report:config");
  const status: InitStatusResponse = await buildInitStatus();
  return NextResponse.json(status);
});

export const POST = apiHandler(async (_req: NextRequest) => {
  await requirePermission("report:config");
  const summary = await runInitSeed();
  const response: InitRunResponse = { summary };
  return NextResponse.json(response);
});
