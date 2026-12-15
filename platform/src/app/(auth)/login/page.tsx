import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import type { AuthUser } from "@/types/auth";
import { LoginForm } from "./LoginForm";

export default async function LoginPage() {
  let user: AuthUser | null = null;
  try {
    user = await getCurrentUser();
  } catch (err) {
    console.error("login page session check failed:", err);
  }
  if (user) {
    redirect("/dashboard");
  }
  return <LoginForm />;
}
