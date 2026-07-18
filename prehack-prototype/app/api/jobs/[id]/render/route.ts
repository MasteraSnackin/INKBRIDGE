import { randomUUID } from "node:crypto";
import { rename, rm, writeFile } from "node:fs/promises";
import { renderTransition } from "@/lib/ffmpeg";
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
import { validateTransition } from "@/lib/validation";
import { buildProvenance } from "@/lib/provenance";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  if (!sameOrigin(request)) return Response.json({ error: "Cross-origin request rejected" }, { status: 403 });
  const { id } = await params;
  const temporaryName = `inkbridge-transition-${randomUUID()}.part.mp4`;
  let inputAccepted = false;
  try {
    const requestedTransition = await request.json();
    const job = await withJobLock(id, async () => {
      const current = await readJob(id);
      if (
        ["simulating", "submitting", "queued", "in_progress", "cancelling", "rendering"]
          .includes(current.status) ||
        isActiveFalRequest(current)
      ) {
        throw new JobStateError("This shot already has an active operation");
      }
      if (!current.styled?.duration || !current.source.duration) {
        throw new Error("Create a styled version before rendering");
      }
      const mismatch = Math.abs(current.source.duration - current.styled.duration);
      if (mismatch > 0.16) {
        throw new Error("Source and styled clips are not time-aligned; regenerate the styled clip");
      }
      const duration = Math.min(current.source.duration, current.styled.duration);
      const transition = validateTransition(requestedTransition, duration);
      inputAccepted = true;
      const styledFileName = current.styled.fileName;
      const startedAt = new Date().toISOString();
      const rendering = appendJobEvent({
        ...current,
        status: "rendering",
        error: undefined,
        updatedAt: startedAt,
      }, "render", "Frame-locked transition render started", startedAt);
      const outputName = `inkbridge-transition-${randomUUID()}.mp4`;
      try {
        await writeJob(rendering);
        await rm(jobFile(id, temporaryName), { force: true });
        await renderTransition({
          actionPath: jobFile(id, current.source.fileName),
          inkPath: jobFile(id, styledFileName),
          outputPath: jobFile(id, temporaryName),
          duration,
          sourceHasAudio: Boolean(current.source.hasAudio),
          transition,
        });
        const render = await storedVideo(
          jobFile(id, temporaryName),
          outputName,
          "INKBRIDGE transition export",
        );
        await rename(jobFile(id, temporaryName), jobFile(id, outputName));
        const completedAt = new Date().toISOString();
        const completed = appendJobEvent({
          ...rendering,
          transition,
          render,
          status: "complete" as const,
          updatedAt: completedAt,
        }, "render", "Frame-locked transition render completed", completedAt);
        await writeJob(completed);
        const provenance = buildProvenance(completed);
        await writeFile(jobFile(id, "provenance.json"), JSON.stringify(provenance, null, 2), {
          mode: 0o600,
        });
        if (current.render && current.render.fileName !== outputName) {
          await rm(jobFile(id, current.render.fileName), { force: true }).catch(() => undefined);
        }
        return completed;
      } catch (error) {
        await rm(jobFile(id, outputName), { force: true }).catch(() => undefined);
        const failedAt = new Date().toISOString();
        const failed = appendJobEvent({
          ...current,
          status: "failed" as const,
          error: safeError(error),
          updatedAt: failedAt,
          events: rendering.events,
        }, "render", "Transition render failed; previous export retained", failedAt);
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
    return Response.json({ error: message }, { status: inputAccepted ? 500 : 400 });
  }
}
