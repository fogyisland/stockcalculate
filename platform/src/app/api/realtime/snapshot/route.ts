import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";

export const runtime = "nodejs";

const BRIDGE_URL = process.env.REALTIME_BRIDGE_URL ?? "http://localhost:9002";

export async function GET(req: NextRequest) {
  await requirePermission("realtime:read");
  const codesParam = req.nextUrl.searchParams.get("codes") ?? "";
  const codes = codesParam.split(",").filter((c) => /^\d{6}$/.test(c));
  if (codes.length === 0) {
    return NextResponse.json({ quotes: {} });
  }

  // Ask the bridge for cached quotes via a tiny REST endpoint we'll add
  // — or fall back to empty if not implemented yet. Phase 8 keeps it simple:
  // just return empty; clients fill in via WS updates.
  try {
    const r = await fetch(`${BRIDGE_URL}/snapshot?codes=${codes.join(",")}`, {
      signal: AbortSignal.timeout(2000),
    });
    if (r.ok) {
      const data = (await r.json()) as unknown;
      const quotes =
        data && typeof data === "object" && "quotes" in data && data.quotes && typeof data.quotes === "object"
          ? (data.quotes as Record<string, unknown>)
          : {};
      return NextResponse.json({ quotes });
    }
  } catch {
    // Bridge not running — return empty snapshot. UI will populate via WS.
  }
  return NextResponse.json({ quotes: {} });
}
