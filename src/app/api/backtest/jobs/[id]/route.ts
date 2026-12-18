import { NextResponse } from "next/server";
import { withApiErrorMapping, BadRequestError, ForbiddenError, NotFoundError } from "@/lib/api-error";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

export const GET = withApiErrorMapping<{ id: string }>(async (_req, { params }) => {
  const user = await requirePermission("backtest:run");
  const { id: rawId } = await params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new BadRequestError("invalid job id");
  }

  const job = await prisma.collectionJob.findUnique({
    where: { id },
    select: {
      id: true,
      taskName: true,
      status: true,
      params: true,
      error: true,
      startedAt: true,
      finishedAt: true,
    },
  });

  if (!job) {
    throw new NotFoundError("job not found");
  }

  const jobParams = (job.params ?? {}) as { type?: string; pipelineCmd?: string; userId?: number };
  if (job.taskName !== "report" || jobParams.type !== "factor_pipeline" || jobParams.pipelineCmd !== "backtest") {
    throw new NotFoundError("backtest job not found");
  }

  const isAdmin = user.permissions.includes("prediction:admin");
  if (!isAdmin && jobParams.userId !== user.id) {
    throw new ForbiddenError("forbidden");
  }

  return NextResponse.json({
    job: {
      id: job.id,
      status: job.status,
      errorMessage: job.error,
      startedAt: job.startedAt?.toISOString() ?? null,
      finishedAt: job.finishedAt?.toISOString() ?? null,
    },
  });
});
