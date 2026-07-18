import { randomUUID } from "node:crypto";
import { rename, rm } from "node:fs/promises";
import { simulateInkStyle } from "@/lib/ffmpeg";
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
import { storedVideo } from "@/lib/media";
import { safeError, sameOrigin } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  if (!sameOrigin(request)) return Response.json({ error: "Cross-origin request rejected" }, { status: 403 });
  const { id } = await params;
  const temporaryName = `styled-local-${randomUUID()}.part.mp4`;
  try {
    const job = await withJobLock(id, async () => {
      const current = await readJob(id);
      if (
        ["simulating", "submitting", "queued", "in_progress", "cancelling", "rendering"]
          .includes(current.status) ||
        isActiveFalRequest(current)
      ) {
        throw new JobStateError("This shot already has an active operation");
      }
      const startedAt = new Date().toISOString();
      const simulating = appendJobEvent({
        ...current,
        status: "simulating",
        error: undefined,
        updatedAt: startedAt,
      }, "style", "Local non-AI ink simulation started", startedAt);
      const outputName = `styled-local-${randomUUID()}.mp4`;
      try {
        await writeJob(simulating);
        await rm(jobFile(id, temporaryName), { force: true });
        await simulateInkStyle(
          jobFile(id, current.source.fileName),
          jobFile(id, temporaryName),
        );
        const styled = await storedVideo(
          jobFile(id, temporaryName),
          outputName,
          "Local monochrome simulation",
        );
        await rename(jobFile(id, temporaryName), jobFile(id, outputName));
        const completedAt = new Date().toISOString();
        const completed = appendJobEvent({
          ...simulating,
          status: "styled" as const,
          mode: "local-simulation" as const,
          styled,
          render: undefined,
          fal: undefined,
          updatedAt: completedAt,
        }, "style", "Local non-AI ink simulation completed", completedAt);
        await writeJob(completed);
        await Promise.all([
          current.styled && current.styled.fileName !== outputName
            ? rm(jobFile(id, current.styled.fileName), { force: true }).catch(() => undefined)
            : Promise.resolve(),
          current.render
            ? rm(jobFile(id, current.render.fileName), { force: true }).catch(() => undefined)
            : Promise.resolve(),
        ]);
        return completed;
      } catch (error) {
        await rm(jobFile(id, outputName), { force: true }).catch(() => undefined);
        const failedAt = new Date().toISOString();
        const failed = appendJobEvent({
          ...current,
          status: "failed" as const,
          error: safeError(error),
          updatedAt: failedAt,
          events: simulating.events,
        }, "style", "Local ink simulation failed; previous derivatives retained", failedAt);
        await writeJob(failed).catch(() => undefined);
        throw error;
      }
    });
    return Response.json({ job: toPublicJob(job) });
  } catch (error) {
    await rm(jobFile(id, temporaryName), { force: true }).catch(() => undefined);
    const message = safeError(error);
    if (error instanceof JobBusyError || error instanceof JobStateError) {
      return Response.json({ error: message }, { status: 409 });
    }
    return Response.json({ error: message }, { status: 500 });
  }
}
