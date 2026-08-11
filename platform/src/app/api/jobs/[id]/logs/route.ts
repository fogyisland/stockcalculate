import { NextRequest, NextResponse } from "next/server";
import { JobManager } from "@/lib/job-manager";
import { requirePermission } from "@/lib/auth";

export const runtime = "nodejs";

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  await requirePermission("job:run");
  const { id } = await params;
  const sp = req.nextUrl.searchParams;
  const offset = Number(sp.get("offset") ?? "0");
  const limit = Math.min(Number(sp.get("limit") ?? "100"), 500);
  const result = await JobManager.getInstance().getLogs(Number(id), offset, limit);
  return NextResponse.json(result);
}
