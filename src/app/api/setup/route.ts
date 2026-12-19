import { NextRequest, NextResponse } from "next/server";
import { apiHandler, BadRequestError, ConflictError, ForbiddenError } from "@/lib/api-error";
import { buildEnvStatus, getEnvJobState, startEnvJob } from "@/lib/env-setup";
import type { EnvAction } from "@/lib/env-setup-types";
import { isDatabaseUrlWritten, isSetupMode } from "@/lib/setup-guard";

export const runtime = "nodejs";

/**
 * 首次部署向导 API（免登录，仅在 setup 模式下可用）。
 *
 *   GET  → 自检结果 + 任务状态 + setup 模式信息
 *   POST → 启动一个固定动作（venv / pip / writePythonBin / all / databaseUrl）
 *
 * 动作是固定枚举，依赖清单固定为包内 `scripts/requirements.txt`，不接受任何
 * 用户输入的包名、URL 或路径。`databaseUrl` 只写入 `DATABASE_URL` 这一个键。
 *
 * 访问控制：进程内没有 `DATABASE_URL` 时本路由可用；配置生效并重启后返回 403。
 * setup 模式期间**不限制来源** —— 部署时请确保端口只在受控网络内可达。
 */

const ACTIONS: readonly EnvAction[] = ["venv", "pip", "writePythonBin", "all", "databaseUrl"];

function assertSetupMode(): void {
  if (!isSetupMode()) {
    throw new ForbiddenError("setup 模式未开启（DATABASE_URL 已配置），请使用 /admin/env");
  }
}

interface ParsedAction {
  action: EnvAction;
  databaseUrl?: string;
}

function parseBody(body: unknown): ParsedAction {
  if (!body || typeof body !== "object") {
    throw new BadRequestError("请求体必须是 JSON 对象");
  }
  const raw = (body as { action?: unknown }).action;
  if (typeof raw !== "string" || !ACTIONS.includes(raw as EnvAction)) {
    throw new BadRequestError(`action 必须是 ${ACTIONS.join(" / ")} 之一`);
  }
  const action = raw as EnvAction;
  if (action !== "databaseUrl") return { action };

  const databaseUrl = (body as { databaseUrl?: unknown }).databaseUrl;
  if (typeof databaseUrl !== "string" || !databaseUrl.trim()) {
    throw new BadRequestError("action=databaseUrl 时必须提供 databaseUrl");
  }
  if (databaseUrl.length > 512) {
    throw new BadRequestError("databaseUrl 过长");
  }
  return { action, databaseUrl };
}

export const GET = apiHandler(async (_req: NextRequest) => {
  assertSetupMode();
  const status = await buildEnvStatus();
  return NextResponse.json({
    status,
    job: getEnvJobState(),
    setup: {
      enabled: true,
      databaseUrlWritten: await isDatabaseUrlWritten(),
    },
  });
});

export const POST = apiHandler(async (req: NextRequest) => {
  assertSetupMode();
  const body: unknown = await req.json().catch(() => null);
  const { action, databaseUrl } = parseBody(body);
  if (!startEnvJob(action, databaseUrl)) {
    throw new ConflictError(getEnvJobState().error ?? "已有环境任务在执行，请等待其结束");
  }
  return NextResponse.json({ job: getEnvJobState() }, { status: 202 });
});
