import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { PredictionDetailPage } from "./PredictionDetailPage";

export default async function Page({
  params,
}: {
  params: Promise<{ code: string }>;
}) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!user.permissions.includes("report:export")) redirect("/dashboard");
  const { code } = await params;
  return <PredictionDetailPage code={code} />;
}
