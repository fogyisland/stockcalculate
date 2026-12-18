import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { ScreenerPage } from "./ScreenerPage";

export default async function Page() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!user.permissions.includes("screener:run")) redirect("/dashboard");
  return <ScreenerPage />;
}
