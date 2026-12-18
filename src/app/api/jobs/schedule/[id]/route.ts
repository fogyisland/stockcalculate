import { NextResponse } from "next/server";
import { JobManager } from "@/lib/job-manager";
import { requirePermission } from "@/lib/auth";
import { withApiErrorMapping } from "@/lib/api-error";

export const runtime = "nodejs";

export const DELETE = withApiErrorMapping<{ id: string }>(async (_req, { params }) => {
  await requirePermission("job:run");
  const { id } = await params;
  try {
    await JobManager.getInstance().cancelSchedule(Number(id));
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
});
