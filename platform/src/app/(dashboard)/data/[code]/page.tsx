import { redirect, notFound } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { dataService } from "@/lib/data-service";
import { KLinePage } from "./KLinePage";

export default async function Page({ params }: { params: Promise<{ code: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const { code } = await params;
  const stock = await dataService.getStock(code);
  if (!stock) notFound();

  return <KLinePage stock={stock} hasDaily={dataService.hasDaily(code)} />;
}
