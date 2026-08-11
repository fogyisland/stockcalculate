import { NextRequest, NextResponse } from "next/server";
import { JobManager } from "@/lib/job-manager";
import { requirePermission } from "@/lib/auth";

export const runtime = "nodejs";

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  await requirePermission("job:run");
  const { id } = await params;
  try {
    await JobManager.getInstance().cancelSchedule(Number(id));
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
}
