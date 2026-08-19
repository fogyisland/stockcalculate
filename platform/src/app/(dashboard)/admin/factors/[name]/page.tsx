import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import FactorDetailPage from "./FactorDetailPage";

export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ name: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!user.permissions.includes("report:config")) redirect("/dashboard");
  const { name } = await params;
  return <FactorDetailPage factorName={decodeURIComponent(name)} />;
}