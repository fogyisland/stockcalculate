import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { MePage } from "./MePage";

export const dynamic = "force-dynamic";

export default async function Page() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return <MePage user={user} />;
}
