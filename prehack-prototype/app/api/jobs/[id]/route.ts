import {
  deleteJob,
  isActiveFalRequest,
  JobBusyError,
  JobStateError,
  readJob,
  toPublicJob,
  withJobLock,
} from "@/lib/job-store";
import { isLoopbackRequest, safeError, sameOrigin } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  if (!isLoopbackRequest(request)) {
    return Response.json({ error: "Local request rejected" }, { status: 403 });
  }
  try {
    const { id } = await params;
    return Response.json({ job: toPublicJob(await readJob(id)) });
  } catch (error) {
    return Response.json({ error: safeError(error) }, { status: 404 });
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  if (!sameOrigin(request)) {
    return Response.json({ error: "Cross-origin request rejected" }, { status: 403 });
  }
  try {
    const { id } = await params;
    await withJobLock(id, async () => {
      const job = await readJob(id);
      if (
        ["simulating", "submitting", "queued", "in_progress", "cancelling", "rendering"]
          .includes(job.status) ||
        isActiveFalRequest(job)
      ) {
        throw new JobStateError("An active operation cannot be deleted from this prototype");
      }
      if (["IN_QUEUE", "IN_PROGRESS"].includes(job.fal?.queueStatus ?? "")) {
        throw new JobStateError("Cancel or finish the fal request before deleting local files");
      }
      await deleteJob(id);
    });
    return Response.json({ deleted: true });
  } catch (error) {
    const status = error instanceof JobBusyError || error instanceof JobStateError ? 409 : 404;
    return Response.json({ error: safeError(error) }, { status });
  }
}
