import { NextResponse, type NextRequest } from "next/server";

const PUBLIC_PATHS = ["/", "/login", "/api/auth/login"];

/**
 * 首次部署向导的免登录路径。
 *
 * 首次部署时进程内没有 `DATABASE_URL`，登录必然失败，因此这两个路径必须放行。
 * 这里**不做**「是否 setup 模式」的判断：中间件跑在 edge runtime，读运行期环境变量
 * 不可靠，而且真正的判定必须与 API 一致。判定统一放在 Node 侧：
 *   - `/setup` 页面：非 setup 模式直接 `redirect('/login')`；
 *   - `/api/setup` 路由：非 setup 模式抛 403。
 * 两者都不暴露任何数据，向导本身还要一次性口令才能操作。
 */
const SETUP_PATHS = ["/setup", "/api/setup"];

function isSetupPath(pathname: string): boolean {
  return SETUP_PATHS.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const hasSession = !!req.cookies.get("sp_session")?.value;

  if (
    PUBLIC_PATHS.includes(pathname) ||
    isSetupPath(pathname) ||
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
