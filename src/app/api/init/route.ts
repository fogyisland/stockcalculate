import { NextRequest, NextResponse } from "next/server";
import { apiHandler, BadRequestError, ConflictError, ForbiddenError } from "@/lib/api-error";
import { buildEnvStatus, getEnvJobState, startEnvJob } from "@/lib/env-setup";
import type { EnvAction } from "@/lib/env-setup-types";
import { isDatabaseUrlWritten, isUninitialized } from "@/lib/init-guard";

export const runtime = "nodejs";

/**
 * 初始化向导 API（免登录，仅在未初始化时可用）。
 *
 *   GET  → 自检结果 + 任务状态 + 初始化状态
 *   POST → 启动一个固定动作（venv / pip / writePythonBin / all / databaseUrl）
 *
 * 动作是固定枚举，依赖清单固定为包内 `scripts/requirements.txt`，不接受任何
 * 用户输入的包名、URL 或路径。`databaseUrl` 只写入 `DATABASE_URL` 这一个键。
 *
 * 访问控制：进程内没有 `DATABASE_URL` 时本路由可用（`server.ts` 同时把全站熔断
 * 到 `/init`）；配置生效并重启后返回 403。未初始化期间**不限制来源** ——
 * 部署时请确保端口只在受控网络内可达。
 */

const ACTIONS: readonly EnvAction[] = ["venv", "pip", "writePythonBin", "all", "databaseUrl"];

function assertUninitialized(): void {
  if (!isUninitialized()) {
    throw new ForbiddenError("站点已完成初始化，/init 已封禁；请使用 /admin/env");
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
  assertUninitialized();
  const status = await buildEnvStatus();
  return NextResponse.json({
    status,
    job: getEnvJobState(),
    init: {
      enabled: true,
      databaseUrlWritten: await isDatabaseUrlWritten(),
    },
  });
});

export const POST = apiHandler(async (req: NextRequest) => {
  assertUninitialized();
  const body: unknown = await req.json().catch(() => null);
  const { action, databaseUrl } = parseBody(body);
  if (!startEnvJob(action, databaseUrl)) {
    throw new ConflictError(getEnvJobState().error ?? "已有初始化任务在执行，请等待其结束");
  }
  return NextResponse.json({ job: getEnvJobState() }, { status: 202 });
});
