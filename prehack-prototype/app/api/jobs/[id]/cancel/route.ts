import { cancelFalGeneration, FalAuthenticationError } from "@/lib/fal";
import {
  appendJobEvent,
  JobBusyError,
  JobStateError,
  readJob,
  toPublicJob,
  withJobLock,
  writeJob,
} from "@/lib/job-store";
import { safeError, sameOrigin } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  if (!sameOrigin(request)) {
    return Response.json({ error: "Cross-origin request rejected" }, { status: 403 });
  }
  const { id } = await params;
  try {
    const job = await withJobLock(id, async () => {
      const current = await readJob(id);
      const activeQueue = ["IN_QUEUE", "IN_PROGRESS"].includes(current.fal?.queueStatus ?? "");
      const activeStatus = ["queued", "in_progress", "cancelling"].includes(current.status);
      if (!current.fal || current.mode !== "fal" || (!activeQueue && !activeStatus)) {
        throw new JobStateError("Only an active fal request can be cancelled");
      }

      const previousStatus = current.fal.queueStatus === "IN_PROGRESS"
        ? "in_progress"
        : "queued";
      const requestedAt = new Date().toISOString();
      const cancelling = appendJobEvent({
        ...current,
        status: "cancelling",
        error: undefined,
        updatedAt: requestedAt,
      }, "queue", "fal cancellation requested", requestedAt);
      await writeJob(cancelling);

      try {
        const cancelled = await cancelFalGeneration(cancelling);
        cancelled.updatedAt = new Date().toISOString();
        await writeJob(cancelled);
        return cancelled;
      } catch (error) {
        const failedAt = new Date().toISOString();
        const message = error instanceof FalAuthenticationError
          ? "fal key rejected; replace the key before retrying cancellation"
          : "fal cancellation was not confirmed; the request may still be active";
        const recoverable = appendJobEvent({
          ...cancelling,
          status: previousStatus,
          error: message,
          updatedAt: failedAt,
          fal: {
            ...cancelling.fal!,
            lastPollError: error instanceof FalAuthenticationError
              ? "authentication"
              : "cancellation error",
            lastCheckedAt: failedAt,
          },
        }, "queue", message, failedAt);
        await writeJob(recoverable);
        throw error;
      }
    });
    return Response.json({ job: toPublicJob(job) });
  } catch (error) {
    const status = error instanceof JobBusyError || error instanceof JobStateError
      ? 409
      : error instanceof FalAuthenticationError
        ? 401
        : 502;
    const message = error instanceof FalAuthenticationError
      ? error.message
      : error instanceof JobBusyError || error instanceof JobStateError
        ? safeError(error)
        : "fal cancellation was not confirmed";
    return Response.json({ error: message }, { status });
  }
}
