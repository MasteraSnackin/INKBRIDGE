import {
  ApiError,
  createFalClient,
  isRetryableError,
  type FalClient,
} from "@fal-ai/client";
import { readFile } from "node:fs/promises";
import { FAL_ENDPOINT, type FalLogEntry, type JobRecord } from "@/lib/types";
import { FAL_ESTIMATED_PRICE_PER_SECOND_USD, isFalConfigured } from "@/lib/config";
import {
  looksLikeFalAuthenticationError,
  markFalCredentialVerification,
  withFalCredentialOperation,
} from "@/lib/fal-credentials";
import { appendJobEvent } from "@/lib/job-store";

const QUEUE_REQUEST_TIMEOUT_MS = 30_000;
const RETRYABLE_FAL_RESULT_STATUS_CODES = [408, 429, 500, 502, 503, 504];
const RETRYABLE_FAL_STATUS_CODES = [408, 429, 500, 502, 503, 504];

export function isTerminalFalResultError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    !isRetryableError(error, RETRYABLE_FAL_RESULT_STATUS_CODES)
  );
}

export function isTerminalFalStatusError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    !isRetryableError(error, RETRYABLE_FAL_STATUS_CODES)
  );
}

export function closeAfterTerminalFalStatusError(
  job: JobRecord,
  status: number,
  checkedAt = new Date().toISOString(),
): JobRecord {
  if (!job.fal) return job;
  const closedAfterCancellation =
    status === 404 && Boolean(job.fal.cancellationRequestedAt);
  const message = closedAfterCancellation
    ? "fal no longer reports the request after cancellation was requested; the local request is closed"
    : `fal request status is no longer available (HTTP ${status})`;

  return appendJobEvent({
    ...job,
    status: closedAfterCancellation ? "cancelled" : "failed",
    error: closedAfterCancellation ? undefined : message,
    updatedAt: checkedAt,
    fal: {
      ...job.fal,
      queueStatus: closedAfterCancellation ? "CANCELLED" : "ERROR",
      lastPollError: `terminal status error ${status}`,
      lastCheckedAt: checkedAt,
      ...(closedAfterCancellation ? { cancelledAt: checkedAt } : {}),
    },
  }, "queue", message, checkedAt);
}

export function markFalCancellationRequested(
  job: JobRecord,
  requestedAt = new Date().toISOString(),
): JobRecord {
  if (!job.fal) return job;
  return appendJobEvent({
    ...job,
    status: "cancelling",
    error: undefined,
    updatedAt: requestedAt,
    fal: {
      ...job.fal,
      queueStatus: "CANCELLATION_REQUESTED",
      cancellationRequestedAt: requestedAt,
      lastCheckedAt: requestedAt,
      lastPollError: undefined,
    },
  }, "queue", "fal accepted the cancellation request; completion is still possible until the request resolves", requestedAt);
}

export class FalAuthenticationError extends Error {
  constructor() {
    super("fal rejected the configured key");
    this.name = "FalAuthenticationError";
  }
}

export class FalResultError extends Error {
  readonly job?: JobRecord;

  constructor(
    message = "fal completed but its result could not be retained",
    job?: JobRecord,
  ) {
    super(message);
    this.name = "FalResultError";
    this.job = job;
  }
}

export class FalCheckpointError extends Error {
  readonly queuedJob: JobRecord;

  constructor(queuedJob: JobRecord) {
    super("fal accepted the request but the first local checkpoint write failed");
    this.name = "FalCheckpointError";
    this.queuedJob = queuedJob;
  }
}

export class FalSubmissionUnknownError extends Error {
  constructor() {
    super("fal submission outcome is unknown; check the fal dashboard before retrying");
    this.name = "FalSubmissionUnknownError";
  }
}

export type FalSubmissionCheckpoint = (queuedJob: JobRecord) => Promise<void>;

function timeoutSignal(milliseconds = QUEUE_REQUEST_TIMEOUT_MS): AbortSignal {
  return AbortSignal.timeout(milliseconds);
}

async function uploadStoredFile(
  client: FalClient,
  filePath: string,
  originalName: string,
  mimeType: string,
): Promise<string> {
  const bytes = await readFile(filePath);
  const file = new File([bytes], originalName, { type: mimeType });
  return client.storage.upload(file, { lifecycle: { expiresIn: "7d" } });
}

export async function submitFalGeneration(
  job: JobRecord,
  sourcePath: string,
  referencePath?: string,
  seed?: number,
  onSubmitted?: FalSubmissionCheckpoint,
): Promise<JobRecord> {
  return withFalCredentialOperation(async (credential) => {
    const client = createFalClient({ credentials: credential });
    try {
      const sourceFalUrl = await uploadStoredFile(
        client,
        sourcePath,
        job.source.originalName,
        job.source.mimeType,
      );
      const referenceFalUrl =
        job.reference && referencePath
          ? await uploadStoredFile(
              client,
              referencePath,
              job.reference.originalName,
              job.reference.mimeType,
            )
          : undefined;

      const input = {
        prompt: job.prompt,
        video_url: sourceFalUrl,
        ...(referenceFalUrl ? { reference_image_url: referenceFalUrl } : {}),
        resolution: "720p" as const,
        aspect_ratio: "16:9" as const,
        duration: "0" as const,
        audio_setting: "origin" as const,
        ...(seed === undefined ? {} : { seed }),
        enable_safety_checker: true,
      };

      let submitted;
      try {
        submitted = await client.queue.submit(FAL_ENDPOINT, {
          input,
          storageSettings: { expiresIn: "7d" },
          abortSignal: timeoutSignal(),
        });
      } catch (error) {
        if (looksLikeFalAuthenticationError(error)) throw error;
        // The provider may have accepted a paid request before the response was
        // lost. Do not present this as an ordinary safe-to-retry failure.
        throw new FalSubmissionUnknownError();
      }
      markFalCredentialVerification(credential, "accepted");

      const now = new Date().toISOString();
      const queued = appendJobEvent({
        ...job,
        mode: "fal",
        status: "queued",
        styled: undefined,
        render: undefined,
        error: undefined,
        submissionOutcomeUnknown: undefined,
        fal: {
          endpoint: FAL_ENDPOINT,
          requestId: submitted.request_id,
          submittedAt: now,
          input,
          queueStatus: "IN_QUEUE",
          logs: [],
          statusHistory: [{ checkedAt: now, status: "IN_QUEUE" }],
          sourceFalUrl,
          referenceFalUrl,
          estimatedCostUsd: Number(
            ((job.source.duration ?? 0) * FAL_ESTIMATED_PRICE_PER_SECOND_USD).toFixed(2),
          ),
          pricePerSecondUsd: FAL_ESTIMATED_PRICE_PER_SECOND_USD,
          pollFailures: 0,
          lastCheckedAt: now,
        },
      }, "queue", "fal request accepted; request identifier retained", now);

      // This callback is deliberately the first awaited work after queue.submit.
      // It narrows request-ID loss to the unavoidable response/write crash window.
      try {
        await onSubmitted?.(queued);
      } catch {
        throw new FalCheckpointError(queued);
      }
      return queued;
    } catch (error) {
      if (looksLikeFalAuthenticationError(error)) {
        markFalCredentialVerification(credential, "rejected");
        throw new FalAuthenticationError();
      }
      throw error;
    }
  });
}

function mergedFalLogs(existing: FalLogEntry[], incoming: FalLogEntry[]): FalLogEntry[] {
  return [...existing, ...incoming]
    .filter(
      (entry, index, all) =>
        index === all.findIndex((candidate) => JSON.stringify(candidate) === JSON.stringify(entry)),
    )
    .slice(-200);
}

function statusMessage(status: string, cancellationRequested = false): string | undefined {
  if (status === "IN_QUEUE") return "fal request is waiting in the queue";
  if (status === "IN_PROGRESS") return "fal generation is in progress";
  if (status === "COMPLETED") {
    return cancellationRequested
      ? "fal generation completed after cancellation was requested"
      : "fal generation completed";
  }
  if (status === "CANCELLED") return "fal request was cancelled";
  if (status === "FAILED" || status === "ERROR") return "fal generation failed";
  return undefined;
}

export async function checkFalGeneration(job: JobRecord): Promise<{
  job: JobRecord;
  outputUrl?: string;
}> {
  if (!isFalConfigured() || !job.fal) throw new Error("No fal generation is attached to this job");
  const falRecord = job.fal;
  return withFalCredentialOperation(async (credential) => {
    const client = createFalClient({ credentials: credential });

    let status;
    try {
      status = await client.queue.status(FAL_ENDPOINT, {
        requestId: falRecord.requestId,
        logs: true,
        abortSignal: timeoutSignal(),
      });
      markFalCredentialVerification(credential, "accepted");
    } catch (error) {
      if (looksLikeFalAuthenticationError(error)) {
        markFalCredentialVerification(credential, "rejected");
        throw new FalAuthenticationError();
      }
      throw error;
    }

    const checkedAt = new Date().toISOString();
    const raw = status as unknown as Record<string, unknown>;
    const statusName = String(raw.status ?? "UNKNOWN").toUpperCase();
    const incomingLogs = Array.isArray(raw.logs) ? (raw.logs as FalLogEntry[]) : [];
    const previousStatus = falRecord.statusHistory.at(-1);
    const nextStatusEvent = {
      checkedAt,
      status: statusName,
      queuePosition:
        typeof raw.queue_position === "number" ? raw.queue_position : undefined,
      metrics: raw.metrics,
    };
    const statusHistory =
      previousStatus?.status === statusName &&
      previousStatus.queuePosition === nextStatusEvent.queuePosition
        ? [...falRecord.statusHistory.slice(0, -1), nextStatusEvent]
        : [...falRecord.statusHistory, nextStatusEvent];

    const cancellationRequested = Boolean(falRecord.cancellationRequestedAt);
    const nextStatus = statusName === "IN_PROGRESS"
      ? cancellationRequested ? "cancelling" : "in_progress"
      : statusName === "IN_QUEUE"
        ? cancellationRequested ? "cancelling" : "queued"
        : statusName === "CANCELLED"
          ? "cancelled"
          : statusName === "FAILED" || statusName === "ERROR"
            ? "failed"
            : job.status;
    let next: JobRecord = {
      ...job,
      status: nextStatus,
      error:
        statusName === "FAILED" || statusName === "ERROR"
          ? "fal generation failed"
          : undefined,
      fal: {
        ...falRecord,
        queueStatus: statusName,
        logs: mergedFalLogs(falRecord.logs, incomingLogs),
        statusHistory: statusHistory.slice(-100),
        pollFailures:
          statusName === "COMPLETED" ? falRecord.pollFailures ?? 0 : 0,
        lastPollError: undefined,
        lastCheckedAt: checkedAt,
        ...(statusName === "CANCELLED" ? { cancelledAt: checkedAt } : {}),
      },
    };

    if (previousStatus?.status !== statusName) {
      const message = statusMessage(statusName, cancellationRequested);
      if (message) next = appendJobEvent(next, "queue", message, checkedAt);
    }
    if (["CANCELLED", "FAILED", "ERROR"].includes(statusName)) return { job: next };
    if (statusName !== "COMPLETED") return { job: next };
    if (typeof raw.error === "string" && raw.error) {
      return {
        job: appendJobEvent(
          {
            ...next,
            status: "failed",
            error: "fal generation failed",
            fal: {
              ...next.fal!,
              queueStatus: "ERROR",
              lastPollError: "generation error",
            },
          },
          "result",
          "fal completed with a generation error",
          checkedAt,
        ),
      };
    }

    let result;
    try {
      result = await client.queue.result(FAL_ENDPOINT, {
        requestId: falRecord.requestId,
        abortSignal: timeoutSignal(),
      });
      markFalCredentialVerification(credential, "accepted");
    } catch (error) {
      if (looksLikeFalAuthenticationError(error)) {
        markFalCredentialVerification(credential, "rejected");
        throw new FalAuthenticationError();
      }
      if (isTerminalFalResultError(error)) {
        const status = error instanceof ApiError ? error.status : "unknown";
        const failed = appendJobEvent({
          ...next,
          status: "failed",
          error: "fal completed but its result could not be retrieved",
          fal: {
            ...next.fal!,
            queueStatus: "ERROR",
            lastPollError: `terminal result error ${status}`,
          },
        }, "result", "fal returned a terminal result error", checkedAt);
        return { job: failed };
      }
      throw new FalResultError(
        "fal completed but its result could not be retrieved",
        next,
      );
    }
    const data = result.data as unknown as Record<string, unknown>;
    const video = data.video as Record<string, unknown> | undefined;
    const outputUrl = typeof video?.url === "string" ? video.url : undefined;
    if (!outputUrl) {
      return {
        job: appendJobEvent({
          ...next,
          status: "failed",
          error: "fal completed without returning a usable video",
          fal: {
            ...next.fal!,
            queueStatus: "ERROR",
            lastPollError: "missing result video",
          },
        }, "result", "fal completed without a usable video result", checkedAt),
      };
    }

    next = appendJobEvent({
      ...next,
      fal: {
        ...next.fal!,
        result: data,
        seed: typeof data.seed === "number" ? data.seed : undefined,
        actualPrompt:
          typeof data.actual_prompt === "string" ? data.actual_prompt : null,
        completedAt: checkedAt,
      },
    }, "result", "fal output metadata retained; local download can begin", checkedAt);

    return { job: next, outputUrl };
  });
}

export async function cancelFalGeneration(job: JobRecord): Promise<JobRecord> {
  if (!isFalConfigured() || !job.fal) throw new Error("No fal generation is attached to this job");
  const falRecord = job.fal;
  return withFalCredentialOperation(async (credential) => {
    const client = createFalClient({ credentials: credential });
    try {
      await client.queue.cancel(FAL_ENDPOINT, {
        requestId: falRecord.requestId,
        abortSignal: timeoutSignal(),
      });
      markFalCredentialVerification(credential, "accepted");
    } catch (error) {
      if (looksLikeFalAuthenticationError(error)) {
        markFalCredentialVerification(credential, "rejected");
        throw new FalAuthenticationError();
      }
      throw error;
    }

    return markFalCancellationRequested(job);
  });
}
