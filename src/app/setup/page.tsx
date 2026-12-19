import { redirect } from "next/navigation";
import { isSetupMode } from "@/lib/setup-guard";
import { SetupWizard } from "./SetupWizard";

export const dynamic = "force-dynamic";

/**
 * 首次部署向导（免登录）。
 *
 * 仅在进程内没有 `DATABASE_URL` 时可用；配置生效并重启后这里直接跳回登录页。
 * setup 模式期间不限制访问来源 —— 部署时请确保端口只在受控网络内可达。
 */
export default function SetupPage() {
  if (!isSetupMode()) redirect("/login");
  return <SetupWizard />;
}
