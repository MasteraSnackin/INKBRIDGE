import { randomUUID } from "node:crypto";
import { rename, rm } from "node:fs/promises";
import { ApiError } from "@fal-ai/client";
import {
  checkFalGeneration,
  closeAfterTerminalFalStatusError,
  FalAuthenticationError,
  FalResultError,
  isTerminalFalStatusError,
} from "@/lib/fal";
import {
  appendJobEvent,
  isActiveFalRequest,
  JobBusyError,
  jobFile,
  readJob,
  recordFalPollFailure,
  toPublicJob,
  withJobLock,
  writeJob,
} from "@/lib/job-store";
import { downloadMedia, storedVideo } from "@/lib/media";
import { sameOrigin } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface PollResponse {
  job: Awaited<ReturnType<typeof readJob>>;
  status: number;
  error?: string;
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  if (!sameOrigin(request)) {
    return Response.json({ error: "Cross-origin request rejected" }, { status: 403 });
  }
  const { id } = await params;
  const temporaryName = `styled-fal-${randomUUID()}.part.mp4`;
  try {
    const outcome = await withJobLock(id, async (): Promise<PollResponse> => {
      const current = await readJob(id);
      if (!current.fal || (current.fal.result && current.styled)) {
        return { job: current, status: 200 };
      }
      if (
        current.status === "cancelled" ||
        (current.status === "failed" && !isActiveFalRequest(current))
      ) {
        return { job: current, status: 200 };
      }

      let checked;
      try {
        checked = await checkFalGeneration(current);
      } catch (error) {
        const checkedAt = new Date().toISOString();
        if (error instanceof FalAuthenticationError) {
          const recoverable = appendJobEvent({
            ...current,
            error: "fal key rejected; replace the key to resume status checks",
            updatedAt: checkedAt,
            fal: {
              ...current.fal,
              lastPollError: "authentication",
              lastCheckedAt: checkedAt,
            },
          }, "queue", "fal key rejected; polling can resume after key replacement", checkedAt);
          await writeJob(recoverable);
          return { job: recoverable, status: 401, error: recoverable.error };
        }
        if (error instanceof FalResultError) {
          const retry = recordFalPollFailure(error.job ?? current, checkedAt);
          retry.updatedAt = checkedAt;
          await writeJob(retry);
          return { job: retry, status: 202 };
        }
        if (isTerminalFalStatusError(error)) {
          const status = error instanceof ApiError ? error.status : 500;
          const terminal = closeAfterTerminalFalStatusError(current, status, checkedAt);
          await writeJob(terminal);
          return { job: terminal, status: 200 };
        }

        const retry = recordFalPollFailure(current, checkedAt);
        retry.updatedAt = checkedAt;
        await writeJob(retry);
        return {
          job: retry,
          status: 202,
        };
      }

      let next = checked.job;
      if (["failed", "cancelled"].includes(next.status)) {
        next.updatedAt = new Date().toISOString();
        await writeJob(next);
        return { job: next, status: 200 };
      }

      if (checked.outputUrl && !next.styled) {
        const outputName = `styled-fal-${randomUUID()}.mp4`;
        try {
          await rm(jobFile(id, temporaryName), { force: true });
          await downloadMedia(checked.outputUrl, jobFile(id, temporaryName));
          const styled = await storedVideo(
            jobFile(id, temporaryName),
            outputName,
            "fal WAN 2.7 output",
          );
          const mismatch = Math.abs((next.source.duration ?? 0) - (styled.duration ?? 0));
          if (mismatch > 0.16) {
            await rm(jobFile(id, temporaryName), { force: true }).catch(() => undefined);
            const failedAt = new Date().toISOString();
            const failed = appendJobEvent({
              ...next,
              status: "failed",
              error: "fal output duration does not match the source clip",
              updatedAt: failedAt,
              fal: next.fal
                ? {
                    ...next.fal,
                    queueStatus: "ERROR",
                    lastPollError: "generated duration mismatch",
                    lastCheckedAt: failedAt,
                  }
                : undefined,
            }, "result", "fal output was rejected because its duration did not match the source", failedAt);
            await writeJob(failed);
            return { job: failed, status: 200 };
          }
          await rename(jobFile(id, temporaryName), jobFile(id, outputName));
          const retainedAt = new Date().toISOString();
          next = appendJobEvent({
            ...next,
            styled,
            status: "styled",
            error: undefined,
            fal: next.fal
              ? {
                  ...next.fal,
                  pollFailures: 0,
                  lastPollError: undefined,
                }
              : undefined,
          }, "result", "fal video downloaded, validated and retained locally", retainedAt);
        } catch {
          await rm(jobFile(id, temporaryName), { force: true }).catch(() => undefined);
          const checkedAt = new Date().toISOString();
          const retry = recordFalPollFailure(next, checkedAt);
          retry.updatedAt = checkedAt;
          await writeJob(retry);
          return { job: retry, status: 202 };
        }
      }

      next.updatedAt = new Date().toISOString();
      await writeJob(next);
      return { job: next, status: checked.outputUrl ? 200 : 202 };
    });

    return Response.json(
      { job: toPublicJob(outcome.job), ...(outcome.error ? { error: outcome.error } : {}) },
      { status: outcome.status },
    );
  } catch (error) {
    await rm(jobFile(id, temporaryName), { force: true }).catch(() => undefined);
    if (error instanceof JobBusyError) {
      const current = await readJob(id).catch(() => undefined);
      if (current) return Response.json({ job: toPublicJob(current) }, { status: 202 });
    }
    return Response.json({ error: "Unable to update fal status" }, { status: 502 });
  }
}
