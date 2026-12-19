import { redirect } from "next/navigation";
import { isSetupMode } from "@/lib/setup-guard";
import { SetupWizard } from "./SetupWizard";

export const dynamic = "force-dynamic";

/**
 * 首次部署向导（免登录）。
 *
 * 仅在进程内没有 `DATABASE_URL` 时可用；配置生效并重启后这里直接跳回登录页。
 * 真正的鉴权在 `/api/setup`：必须持有服务端启动日志打印的一次性口令。
 */
export default function SetupPage() {
  if (!isSetupMode()) redirect("/login");
  return <SetupWizard />;
}
