import { randomUUID } from "node:crypto";
import { chmod, copyFile } from "node:fs/promises";
import {
  deleteJob,
  ensureJobDirectory,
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
import type { JobRecord } from "@/lib/types";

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
  const duplicateId = randomUUID();
  try {
    const duplicate = await withJobLock(id, async () => {
      const current = await readJob(id);
      if (
        ["simulating", "submitting", "queued", "in_progress", "cancelling", "rendering"]
          .includes(current.status) ||
        isActiveFalRequest(current)
      ) {
        throw new JobStateError("Wait for the active operation before creating another style version");
      }

      await ensureJobDirectory(duplicateId);
      await copyFile(
        jobFile(id, current.source.fileName),
        jobFile(duplicateId, current.source.fileName),
      );
      await chmod(jobFile(duplicateId, current.source.fileName), 0o600);
      if (current.reference) {
        await copyFile(
          jobFile(id, current.reference.fileName),
          jobFile(duplicateId, current.reference.fileName),
        );
        await chmod(jobFile(duplicateId, current.reference.fileName), 0o600);
      }

      const now = new Date().toISOString();
      const job: JobRecord = {
        schemaVersion: "inkbridge-prototype-job-v1",
        id: duplicateId,
        createdAt: now,
        updatedAt: now,
        status: "uploaded",
        mode: null,
        prompt: current.prompt,
        source: { ...current.source },
        reference: current.reference ? { ...current.reference } : undefined,
        transition: { ...current.transition },
        events: [{
          at: now,
          stage: "source",
          message: `New style version created from local shot ${current.id.slice(0, 8)}`,
        }],
      };
      await writeJob(job);
      return job;
    });

    return Response.json({ job: toPublicJob(duplicate) }, { status: 201 });
  } catch (error) {
    await deleteJob(duplicateId).catch(() => undefined);
    const status = error instanceof JobBusyError || error instanceof JobStateError ? 409 : 500;
    return Response.json({ error: safeError(error) }, { status });
  }
}
