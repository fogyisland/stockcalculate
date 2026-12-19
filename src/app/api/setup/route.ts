import { NextRequest, NextResponse } from "next/server";
import { apiHandler, BadRequestError, ForbiddenError, ConflictError } from "@/lib/api-error";
import { buildEnvStatus, getEnvJobState, startEnvJob } from "@/lib/env-setup";
import type { EnvAction } from "@/lib/env-setup-types";
import {
  ensureSetupToken,
  isDatabaseUrlWritten,
  isSetupMode,
  readTokenFromHeaders,
  tokenMatches,
} from "@/lib/setup-guard";

export const runtime = "nodejs";

/**
 * 首次部署向导 API（**免登录**，但受 setup 模式 + 一次性 token 保护）。
 *
 *   GET  → 自检结果 + 任务状态 + setup 模式信息
 *   POST → 启动一个固定动作（venv / pip / writePythonBin / all / databaseUrl）
 *
 * 访问前提（缺一不可）：
 *   1. 进程内没有 `DATABASE_URL`（首次部署）—— 配置生效并重启后本路由自动关闭；
 *   2. 请求头 `x-setup-token` 与服务端控制台打印的一次性口令一致。
 *
 * 口令在**服务启动时**生成并打印，攻击者无法抢先获取；比较用常量时间。
 */

const ACTIONS: readonly EnvAction[] = ["venv", "pip", "writePythonBin", "all", "databaseUrl"];

function assertSetupMode(): void {
  if (!isSetupMode()) {
    throw new ForbiddenError("setup 模式未开启（DATABASE_URL 已配置），请使用 /admin/env");
  }
}

function assertAuthorized(req: NextRequest): void {
  const provided = readTokenFromHeaders(req.headers);
  if (!provided || !tokenMatches(provided)) {
    throw new ForbiddenError("setup 口令无效或缺失（见服务端启动日志）");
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

export const GET = apiHandler(async (req: NextRequest) => {
  assertSetupMode();
  // 确保 token 已生成（首次请求时打印一次），但状态查询不要求已授权，
  // 页面需要先知道「处于 setup 模式」才能提示输入口令。
  await ensureSetupToken();
  const provided = readTokenFromHeaders(req.headers);
  const authorized = Boolean(provided && tokenMatches(provided));

  const status = await buildEnvStatus();
  return NextResponse.json({
    status,
    job: getEnvJobState(),
    setup: {
      enabled: true,
      databaseUrlWritten: await isDatabaseUrlWritten(),
      authorized,
    },
  });
});

export const POST = apiHandler(async (req: NextRequest) => {
  assertSetupMode();
  assertAuthorized(req);
  const body: unknown = await req.json().catch(() => null);
  const { action, databaseUrl } = parseBody(body);
  if (!startEnvJob(action, databaseUrl)) {
    throw new ConflictError(getEnvJobState().error ?? "已有环境任务在执行，请等待其结束");
  }
  return NextResponse.json({ job: getEnvJobState() }, { status: 202 });
});
