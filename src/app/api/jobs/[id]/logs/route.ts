import { NextResponse } from "next/server";
import { JobManager } from "@/lib/job-manager";
import { requirePermission } from "@/lib/auth";
import { withApiErrorMapping } from "@/lib/api-error";

export const runtime = "nodejs";

export const GET = withApiErrorMapping<{ id: string }>(async (req, { params }) => {
  await requirePermission("job:run");
  const { id: rawId } = await params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "invalid id" }, { status: 400 });
  }
  const sp = req.nextUrl.searchParams;
  const rawOffset = Number(sp.get("offset") ?? "0");
  const rawLimit = Number(sp.get("limit") ?? "100");
  const offset = Math.max(0, Number.isFinite(rawOffset) ? Math.trunc(rawOffset) : 0);
  const limit = Math.min(500, Math.max(1, Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : 100));
  const result = await JobManager.getInstance().getLogs(id, offset, limit);
  return NextResponse.json(result);
});
