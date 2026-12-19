import { redirect } from "next/navigation";
import { isUninitialized } from "@/lib/init-guard";
import { InitWizard } from "./InitWizard";

export const dynamic = "force-dynamic";

/**
 * 初始化向导（免登录）。
 *
 * 仅在进程内没有 `DATABASE_URL` 时可用；配置生效并重启后这里直接跳回登录页
 * （`server.ts` 的熔断也会把 `/init` 拦掉）。未初始化期间不限制访问来源 ——
 * 部署时请确保端口只在受控网络内可达。
 */
export default function InitPage() {
  if (!isUninitialized()) redirect("/login");
  return <InitWizard />;
}
