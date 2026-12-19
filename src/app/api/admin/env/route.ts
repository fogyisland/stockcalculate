import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { apiHandler, BadRequestError, ConflictError } from "@/lib/api-error";
import {
  buildEnvStatus,
  getEnvJobState,
  startEnvJob,
  type EnvAction,
} from "@/lib/env-setup";

export const runtime = "nodejs";

/**
 * 运行环境自检与 Python 环境准备。
 *
 *   GET  → 自检结果 + 当前任务状态（前端轮询）
 *   POST → 启动一个固定动作（venv / pip / writePythonBin / all）
 *
 * 权限：全部要求 `report:config`（与数据初始化同一级）。动作是固定枚举，
 * 不接受任何用户输入的包名、URL 或路径 —— 触发 `pip install` 等同于代码执行。
 */

const ACTIONS: readonly EnvAction[] = ["venv", "pip", "writePythonBin", "all"];

function parseAction(body: unknown): EnvAction {
  if (!body || typeof body !== "object") {
    throw new BadRequestError("请求体必须是 JSON 对象");
  }
  const raw = (body as { action?: unknown }).action;
  if (typeof raw !== "string" || !ACTIONS.includes(raw as EnvAction)) {
    throw new BadRequestError(`action 必须是 ${ACTIONS.join(" / ")} 之一`);
  }
  return raw as EnvAction;
}

export const GET = apiHandler(async (_req: NextRequest) => {
  await requirePermission("report:config");
  const status = await buildEnvStatus();
  return NextResponse.json({ status, job: getEnvJobState() });
});

export const POST = apiHandler(async (req: NextRequest) => {
  await requirePermission("report:config");
  const body: unknown = await req.json().catch(() => null);
  const action = parseAction(body);
  if (!startEnvJob(action)) {
    throw new ConflictError("已有环境任务在执行，请等待其结束");
  }
  return NextResponse.json({ job: getEnvJobState() }, { status: 202 });
});
