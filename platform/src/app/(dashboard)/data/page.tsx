import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { DataListPage } from "./DataListPage";

export default async function Page() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!user.permissions.includes("data:read")) redirect("/dashboard");
  return <DataListPage />;
}
