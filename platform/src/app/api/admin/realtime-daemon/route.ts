import { NextRequest, NextResponse } from "next/server";
import { apiHandler, BadRequestError } from "@/lib/api-error";
import { requirePermission } from "@/lib/auth";
import { RealtimeDaemonManager } from "@/lib/realtime-daemon-manager";
import { validateDaemonConfigInput } from "@/lib/realtime-daemon-logic";
import type { DaemonAction } from "@/lib/realtime-daemon-types";

export const runtime = "nodejs";

export const GET = apiHandler(async () => {
  await requirePermission("report:config");
  const manager = RealtimeDaemonManager.getInstance();
  await manager.ensureReady();
  const status = await manager.getStatus();
  return NextResponse.json({ status });
});

export const PUT = apiHandler(async (req: NextRequest) => {
  await requirePermission("report:config");
  const body = (await req.json().catch(() => null)) as unknown;
  const validated = validateDaemonConfigInput(body);
  if (!validated.ok) throw new BadRequestError(validated.error);

  const manager = RealtimeDaemonManager.getInstance();
  await manager.ensureReady();
  const status = await manager.updateConfig(validated.value);
  return NextResponse.json({ status });
});

export const POST = apiHandler(async (req: NextRequest) => {
  await requirePermission("report:config");
  const body = (await req.json().catch(() => null)) as { action?: unknown } | null;
  const action = body?.action;
  if (action !== "start" && action !== "stop" && action !== "restart") {
    throw new BadRequestError("action 必须是 start / stop / restart");
  }

  const manager = RealtimeDaemonManager.getInstance();
  await manager.ensureReady();
  const status = await manager.performAction(action as DaemonAction);
  return NextResponse.json({ status });
});
