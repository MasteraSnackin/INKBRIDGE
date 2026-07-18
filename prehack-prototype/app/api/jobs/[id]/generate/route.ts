import { isFalConfigured } from "@/lib/config";
import {
  FalAuthenticationError,
  FalCheckpointError,
  FalSubmissionUnknownError,
  submitFalGeneration,
} from "@/lib/fal";
import {
  appendJobEvent,
  isActiveFalRequest,
  JobBusyError,
  JobStateError,
  jobFile,
  readJob,
  toPublicJob,
  withJobLock,
  writeJob,
} from "@/lib/job-store";
import { safeError, sameOrigin } from "@/lib/security";
import { validateSeed } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  if (!sameOrigin(request)) return Response.json({ error: "Cross-origin request rejected" }, { status: 403 });
  if (!isFalConfigured()) {
    return Response.json({ error: "FAL_KEY is not configured; use the local simulation" }, { status: 503 });
  }
  const { id } = await params;
  try {
    const input = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (input?.costAcknowledged !== true) {
      return Response.json(
        { error: "Confirm the estimated fal cost before submitting" },
        { status: 400 },
      );
    }
    const seed = validateSeed(input.seed);
    const job = await withJobLock(id, async () => {
      let current = await readJob(id);
      if (
        ["simulating", "submitting", "queued", "in_progress", "cancelling", "rendering"]
          .includes(current.status) ||
        isActiveFalRequest(current)
      ) {
        throw new JobStateError("This shot already has an active operation");
      }
      if (
        current.submissionOutcomeUnknown &&
        input.confirmedNoActiveFalRequest !== true
      ) {
        throw new JobStateError(
          "Check the fal dashboard and confirm that no active request exists before retrying",
        );
      }
      const submittingAt = new Date().toISOString();
      current = appendJobEvent({
        ...current,
        status: "submitting",
        mode: "fal",
        fal: undefined,
        error: undefined,
        submissionOutcomeUnknown: undefined,
        updatedAt: submittingAt,
      }, "submit", "fal upload and submission started", submittingAt);
      await writeJob(current);

      try {
        const submitted = await submitFalGeneration(
          current,
          jobFile(id, current.source.fileName),
          current.reference ? jobFile(id, current.reference.fileName) : undefined,
          seed,
          async (queued) => {
            queued.updatedAt = new Date().toISOString();
            await writeJob(queued);
          },
        );
        // The checkpoint callback already persisted this exact request ID.
        // Avoid a redundant write that could be mistaken for submission failure.
        return submitted;
      } catch (error) {
        if (error instanceof FalCheckpointError) {
          // A second immediate write handles a transient first checkpoint failure.
          error.queuedJob.updatedAt = new Date().toISOString();
          await writeJob(error.queuedJob);
          return error.queuedJob;
        }
        const failedAt = new Date().toISOString();
        const outcomeUnknown = error instanceof FalSubmissionUnknownError;
        const message = error instanceof FalAuthenticationError
          ? "fal rejected the configured key; replace it and retry"
          : outcomeUnknown
            ? "fal submission outcome is unknown; check the fal dashboard before any retry"
            : "fal submission did not complete; retry when ready";
        const failed = appendJobEvent({
          ...current,
          status: "failed",
          error: message,
          submissionOutcomeUnknown: outcomeUnknown || undefined,
          updatedAt: failedAt,
        }, "submit", message, failedAt);
        await writeJob(failed);
        if (outcomeUnknown) return failed;
        throw error;
      }
    });
    return Response.json({ job: toPublicJob(job) }, { status: 202 });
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
        : "fal submission did not complete; retry when ready";
    return Response.json({ error: message }, { status });
  }
}
