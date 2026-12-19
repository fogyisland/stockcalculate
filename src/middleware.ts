import { NextResponse, type NextRequest } from "next/server";

const PUBLIC_PATHS = ["/", "/login", "/api/auth/login"];

/**
 * 初始化向导的免登录路径。
 *
 * 首次部署时进程内没有 `DATABASE_URL`，登录必然失败，因此这两个路径必须放行
 * （全站熔断由 `server.ts` 负责：未初始化时其余路径一律跳 `/init`）。
 * 这里**不做**「是否未初始化」的判断：中间件跑在 edge runtime，读运行期环境变量
 * 不可靠，而且真正的判定必须与 API 一致。判定统一放在 Node 侧：
 *   - `/init` 页面：已初始化直接 `redirect('/login')`；
 *   - `/api/init` 路由：已初始化抛 403；
 *   - `server.ts`：已初始化时直接拦截这两个路径。
 */
/** 初始化向导的免登录路径（判定在 Node 侧，见上方注释）。 */
const INIT_PATHS = ["/init", "/api/init"];

function isInitPath(pathname: string): boolean {
  return INIT_PATHS.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const hasSession = !!req.cookies.get("sp_session")?.value;

  if (
    PUBLIC_PATHS.includes(pathname) ||
    isInitPath(pathname) ||
    pathname.startsWith("/_next") ||
    pathname.startsWith("/favicon")
  ) {
    return NextResponse.next();
  }

  if (!hasSession) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "unauthorized", code: "unauthorized" }, { status: 401 });
    }
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"]
};
