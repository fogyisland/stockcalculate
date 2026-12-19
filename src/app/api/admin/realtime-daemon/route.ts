import { NextRequest, NextResponse } from "next/server";
import { apiHandler, BadRequestError, ConflictError } from "@/lib/api-error";
import { requirePermission } from "@/lib/auth";
import { RealtimeDaemonManager } from "@/lib/realtime-daemon-manager";
import { validateDaemonConfigInput } from "@/lib/realtime-daemon-logic";
import {
  checkRealtimeEnv,
  realtimeEnvHint,
} from "@/lib/realtime-env-gate";
import type { DaemonAction } from "@/lib/realtime-daemon-types";

export const runtime = "nodejs";

/**
 * 启动守护进程前确认 Python 环境就绪。
 *
 * 守护进程的解释器在 `RealtimeDaemonManager` 构造时就固定了，所以这里只做拦截：
 * 环境没就绪时明确报错，而不是拉起一个必然崩溃的进程。
 */
async function assertRealtimeEnvReady(): Promise<void> {
  const gate = await checkRealtimeEnv();
  if (!gate.ready) {
    throw new ConflictError(`实时行情环境未就绪：${gate.reason}。${realtimeEnvHint()}`);
  }
}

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
  if (validated.value.enabled) await assertRealtimeEnvReady();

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
  // stop 永远允许（用于止血）；start / restart 需要环境就绪。
  if (action !== "stop") await assertRealtimeEnvReady();

  const manager = RealtimeDaemonManager.getInstance();
  await manager.ensureReady();
  const status = await manager.performAction(action as DaemonAction);
  return NextResponse.json({ status });
});
