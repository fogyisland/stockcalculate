import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { BacktestDetailPage } from "./BacktestDetailPage";

export default async function Page({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!user.permissions.includes("report:export")) redirect("/dashboard");
  return <BacktestDetailPage />;
}