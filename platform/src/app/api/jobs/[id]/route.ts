import { NextRequest, NextResponse } from "next/server";
import { JobManager } from "@/lib/job-manager";
import { requirePermission } from "@/lib/auth";

export const runtime = "nodejs";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  await requirePermission("job:run");
  const { id } = await params;
  const job = await JobManager.getInstance().getJob(Number(id));
  if (!job) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ job });
}
