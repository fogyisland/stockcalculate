import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { DashboardOverview } from "./DashboardOverview";

export default async function Page() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return <DashboardOverview permissions={user.permissions} />;
}
