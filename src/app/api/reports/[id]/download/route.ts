import { NextResponse } from "next/server";
import { promises as fs, createReadStream } from "fs";
import path from "path";
import { Readable } from "stream";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { apiHandler } from "@/lib/api-error";

export const runtime = "nodejs";

export const GET = apiHandler<{ id: string }>(async (req, { params }) => {
  const user = await requirePermission("report:export");
  const { id: idStr } = await params;
  const id = parseInt(idStr, 10);
  if (!Number.isFinite(id)) {
    return NextResponse.json({ error: "invalid id" }, { status: 400 });
  }

  const job = await prisma.collectionJob.findUnique({ where: { id } });
  if (!job || job.taskName !== "report" || job.status !== "done" || !job.artifactPath) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  const jobParams = (job.params ?? {}) as { type?: string; ownerUserId?: unknown };
  if (
    !user.permissions.includes("report:config") &&
    jobParams.type === "watchlist_snapshot" &&
    typeof jobParams.ownerUserId === "number" &&
    jobParams.ownerUserId !== user.id
  ) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  const ext = path.extname(job.artifactPath).slice(1).toLowerCase();
  let targetPath = job.artifactPath;
  let targetMime = job.artifactMime ?? "application/octet-stream";
  let targetSize = job.artifactSize ?? 0;

  // screener_result: 优先 xlsx (若 Accept 或 ?format=xlsx)
  const url = new URL(req.url);
  const formatQuery = url.searchParams.get("format");
  const accept = req.headers.get("accept") ?? "";
  if (ext === "csv" && (formatQuery === "xlsx" || accept.includes("spreadsheetml.sheet"))) {
    const xlsxPath = job.artifactPath.replace(/\.csv$/, ".xlsx");
    try {
      const stat = await fs.stat(xlsxPath);
      targetPath = xlsxPath;
      targetMime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
      targetSize = stat.size;
    } catch {
      if (formatQuery === "xlsx") {
        return NextResponse.json({ error: "xlsx not available" }, { status: 400 });
      }
      // Accept 协商但 xlsx 缺失 → fallback csv
    }
  }

  // 文件存在性
  try {
    const stat = await fs.stat(targetPath);
    targetSize = stat.size;
  } catch {
    return NextResponse.json({ error: "artifact missing" }, { status: 404 });
  }

  const filename = `${id}.${path.extname(targetPath).slice(1)}`;
  const webStream = Readable.toWeb(createReadStream(targetPath)) as ReadableStream<Uint8Array>;
  return new NextResponse(webStream, {
    status: 200,
    headers: {
      "Content-Type": targetMime,
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Content-Length": String(targetSize),
    },
  });
});
