import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { RealtimePage } from "./RealtimePage";

export default async function Page() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!user.permissions.includes("realtime:read")) redirect("/dashboard");
  return <RealtimePage />;
}