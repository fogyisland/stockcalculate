import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import CorrelationMatrixPage from "./CorrelationMatrixPage";

export const dynamic = "force-dynamic";

export default async function Page() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!user.permissions.includes("report:config")) redirect("/dashboard");
  return <CorrelationMatrixPage />;
}