import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { OperationsPage } from "./OperationsPage";

export default async function Page() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!user.permissions.includes("report:config")) redirect("/dashboard");
  return <OperationsPage />;
}
