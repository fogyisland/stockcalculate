import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { withApiErrorMapping } from "@/lib/api-error";
import { REALTIME_SNAPSHOT_PATH } from "@/realtime-server/paths";

export const runtime = "nodejs";

const PORT = process.env.PORT ?? "3855";
const BRIDGE_URL = (
  process.env.REALTIME_BRIDGE_URL ?? `http://127.0.0.1:${PORT}`
).replace(/\/+$/, "");

export const GET = withApiErrorMapping(async (req: NextRequest) => {
  await requirePermission("realtime:read");
  const codesParam = req.nextUrl.searchParams.get("codes") ?? "";
  const codes = codesParam.split(",").filter((c) => /^\d{6}$/.test(c));
  if (codes.length === 0) {
    return NextResponse.json({ quotes: {} });
  }

  // Ask the in-process bridge (same port, virtual directory) for cached quotes.
  try {
    const r = await fetch(`${BRIDGE_URL}${REALTIME_SNAPSHOT_PATH}?codes=${codes.join(",")}`, {
      signal: AbortSignal.timeout(2000),
      cache: "no-store",
    });
    if (r.ok) {
      const data = (await r.json()) as unknown;
      const quotes =
        data && typeof data === "object" && "quotes" in data && data.quotes && typeof data.quotes === "object"
          ? (data.quotes as Record<string, unknown>)
          : {};
      return NextResponse.json({ quotes });
    }
    console.warn(`[realtime] bridge snapshot returned HTTP ${r.status}`);
  } catch (err) {
    // Bridge unavailable — return empty snapshot. UI will populate via WS.
    console.warn(
      "[realtime] bridge snapshot unavailable:",
      err instanceof Error ? err.message : String(err)
    );
  }
  return NextResponse.json({ quotes: {} });
});
