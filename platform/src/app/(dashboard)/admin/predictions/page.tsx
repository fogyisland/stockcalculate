import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { AdminPredictionsOverviewPage } from "./AdminPredictionsOverviewPage";

export default async function Page() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!user.permissions.includes("report:config")) redirect("/dashboard");
  return <AdminPredictionsOverviewPage />;
}
