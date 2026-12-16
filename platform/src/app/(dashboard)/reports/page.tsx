import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { ReportsBrowsePage } from "./ReportsBrowsePage";

export const dynamic = "force-dynamic";

export default async function Page() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!user.permissions.includes("report:export")) redirect("/dashboard");
  return <ReportsBrowsePage />;
}