import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { JobsPage } from "./JobsPage";

export default async function Page() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!user.permissions.includes("job:run")) redirect("/dashboard");
  return <JobsPage />;
}
