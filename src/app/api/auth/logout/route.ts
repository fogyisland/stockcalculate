import { NextResponse } from "next/server";
import { logout } from "@/lib/auth";
import { withApiErrorMapping } from "@/lib/api-error";

export const POST = withApiErrorMapping(async () => {
  await logout();
  return NextResponse.json({ ok: true });
});
