import { redirect } from "next/navigation";
import { getInitStage } from "@/lib/init-guard";
import { InitWizard } from "./InitWizard";

export const dynamic = "force-dynamic";

/**
 * 初始化向导（免登录）。
 *
 * 仅在初始化未完成时可用；完成后 `server.ts` 的熔断会先一步把 `/init` 拦到
 * `/login`，这里再兜一层。未完成期间不限制访问来源 —— 部署时请确保端口只在
 * 受控网络内可达。
 */
export default function InitPage() {
  if (getInitStage() === "ready") redirect("/login");
  return <InitWizard />;
}
