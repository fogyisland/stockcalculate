import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { login } from "@/lib/auth";
import { withApiErrorMapping } from "@/lib/api-error";

const schema = z.object({
  username: z.string().min(1),
  password: z.string().min(1)
});

const LOGIN_WINDOW_MS = 60_000;
const LOGIN_MAX_ATTEMPTS = 15;
const loginAttempts = new Map<string, number[]>();

function isRateLimited(key: string): boolean {
  const now = Date.now();
  const prev = loginAttempts.get(key) ?? [];
  const recent = prev.filter((ts) => now - ts < LOGIN_WINDOW_MS);
  if (recent.length >= LOGIN_MAX_ATTEMPTS) {
    loginAttempts.set(key, recent);
    return true;
  }
  recent.push(now);
  loginAttempts.set(key, recent);
  if (loginAttempts.size > 2000) {
    for (const [k, v] of loginAttempts) {
      if (v.every((ts) => now - ts >= LOGIN_WINDOW_MS)) loginAttempts.delete(k);
    }
  }
  return false;
}

export const POST = withApiErrorMapping(async (req: NextRequest) => {
  const body = await req.json().catch(() => ({}));
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid request" }, { status: 400 });
  }

  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const rateKey = `${ip}:${parsed.data.username}`;
  if (isRateLimited(rateKey)) {
    return NextResponse.json({ error: "too many login attempts, try again later" }, { status: 429 });
  }

  try {
    const user = await login(parsed.data.username, parsed.data.password);
    return NextResponse.json({ user });
  } catch {
    return NextResponse.json({ error: "invalid credentials" }, { status: 401 });
  }
});
