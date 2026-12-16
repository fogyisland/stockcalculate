import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { login } from "@/lib/auth";
import { withApiErrorMapping } from "@/lib/api-error";

const schema = z.object({
  username: z.string().min(1),
  password: z.string().min(1)
});

export const POST = withApiErrorMapping(async (req: NextRequest) => {
  const body = await req.json().catch(() => ({}));
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid request" }, { status: 400 });
  }

  try {
    const user = await login(parsed.data.username, parsed.data.password);
    return NextResponse.json({ user });
  } catch {
    return NextResponse.json({ error: "invalid credentials" }, { status: 401 });
  }
});
