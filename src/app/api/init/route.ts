import { NextRequest, NextResponse } from "next/server";
import { apiHandler, BadRequestError, ConflictError, ForbiddenError } from "@/lib/api-error";
import { getInitStage } from "@/lib/init-guard";
import {
  INIT_ACTIONS,
  buildInitWizardState,
  getInitJobState,
  startInitJob,
  type InitAction,
  type InitJobPayload,
} from "@/lib/init-wizard";

export const runtime = "nodejs";

/**
 * 初始化向导 API（免登录，仅在初始化未完成时可用）。
 *
 *   GET  → 四步状态 + 环境自检 + 任务/播种进度
 *   POST → 启动一个固定动作（database / python* / admin / seeds / finish）
 *
 * 动作是固定枚举，不接受任何用户输入的包名、命令或路径；`database` 只写
 * `DATABASE_URL`，`admin` 只创建管理员账号，`python*` 固定使用包内
 * `scripts/requirements.txt`。
 *
 * 访问控制：初始化完成（`INIT_COMPLETED=1` 或库中已有账号）后一律 403，
 * 之后的环境维护走 `/admin/env`（需 `report:config`）。
 * **未完成期间不限制来源** —— 部署时请确保端口只在受控网络内可达。
 */

function assertNotReady(): void {
  if (getInitStage() === "ready") {
    throw new ForbiddenError("站点已完成初始化，/init 已封禁；请使用 /admin/env");
  }
}

interface ParsedRequest {
  action: InitAction;
  payload: InitJobPayload;
}

function parseBody(body: unknown): ParsedRequest {
  if (!body || typeof body !== "object") {
    throw new BadRequestError("请求体必须是 JSON 对象");
  }
  const raw = (body as { action?: unknown }).action;
  if (typeof raw !== "string" || !INIT_ACTIONS.includes(raw as InitAction)) {
    throw new BadRequestError(`action 必须是 ${INIT_ACTIONS.join(" / ")} 之一`);
  }
  const action = raw as InitAction;
  const payload: InitJobPayload = {};

  if (action === "database") {
    const databaseUrl = (body as { databaseUrl?: unknown }).databaseUrl;
    if (typeof databaseUrl !== "string" || !databaseUrl.trim()) {
      throw new BadRequestError("action=database 时必须提供 databaseUrl");
    }
    if (databaseUrl.length > 512) throw new BadRequestError("databaseUrl 过长");
    payload.databaseUrl = databaseUrl;
  }

  if (action === "admin") {
    const admin = (body as { admin?: unknown }).admin;
    if (!admin || typeof admin !== "object") {
      throw new BadRequestError("action=admin 时必须提供 admin 对象");
    }
    const { username, password, displayName } = admin as {
      username?: unknown;
      password?: unknown;
      displayName?: unknown;
    };
    if (typeof username !== "string" || typeof password !== "string") {
      throw new BadRequestError("admin.username 与 admin.password 必须是字符串");
    }
    if (typeof displayName !== "undefined" && typeof displayName !== "string") {
      throw new BadRequestError("admin.displayName 必须是字符串");
    }
    payload.admin = {
      username,
      password,
      ...(typeof displayName === "string" ? { displayName } : {}),
    };
  }

  return { action, payload };
}

export const GET = apiHandler(async (_req: NextRequest) => {
  assertNotReady();
  const state = await buildInitWizardState();
  return NextResponse.json(state);
});

export const POST = apiHandler(async (req: NextRequest) => {
  assertNotReady();
  const body: unknown = await req.json().catch(() => null);
  const { action, payload } = parseBody(body);
  if (!startInitJob(action, payload)) {
    throw new ConflictError(getInitJobState().error ?? "已有初始化任务在执行，请等待其结束");
  }
  return NextResponse.json({ job: getInitJobState() }, { status: 202 });
});
