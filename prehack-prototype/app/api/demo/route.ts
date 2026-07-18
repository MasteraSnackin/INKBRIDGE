import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { createDemoSource, simulateInkStyle } from "@/lib/ffmpeg";
import {
  ensureJobDirectory,
  jobDirectory,
  jobFile,
  toPublicJob,
  writeJob,
} from "@/lib/job-store";
import { storedVideo } from "@/lib/media";
import { safeError, sameOrigin } from "@/lib/security";
import type { JobRecord } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DEMO_PROMPT =
  "Preserve the exact motion and composition. Transform the scene into original monochrome dry-brush automotive comic artwork with bold ink, white paper and controlled cross-hatching. No logos, lettering or additional vehicles.";

export async function POST(request: Request) {
  if (!sameOrigin(request)) {
    return Response.json({ error: "Cross-origin request rejected" }, { status: 403 });
  }
  const id = randomUUID();
  try {
    await ensureJobDirectory(id);
    const sourceName = "source-demo.mp4";
    const styledName = "styled-local.mp4";
    await createDemoSource(jobFile(id, sourceName));
    await simulateInkStyle(jobFile(id, sourceName), jobFile(id, styledName));
    const [source, styled] = await Promise.all([
      storedVideo(jobFile(id, sourceName), sourceName, "Built-in alignment demonstration"),
      storedVideo(jobFile(id, styledName), styledName, "Local monochrome simulation"),
    ]);
    const now = new Date().toISOString();
    const job: JobRecord = {
      schemaVersion: "inkbridge-prototype-job-v1",
      id,
      createdAt: now,
      updatedAt: now,
      status: "styled",
      mode: "local-simulation",
      prompt: DEMO_PROMPT,
      source,
      styled,
      transition: {
        effect: "brush-shift",
        direction: "action-to-ink",
        wipeDirection: "left-to-right",
        startSeconds: 2.12,
        endSeconds: 3.72,
        feather: 0.1,
        panelHoldFrames: 10,
      },
      events: [
        { at: now, stage: "source", message: "Built-in demonstration created locally" },
        { at: now, stage: "style", message: "Non-AI ink simulation completed locally" },
      ],
    };
    await writeJob(job);
    return Response.json({ job: toPublicJob(job) }, { status: 201 });
  } catch (error) {
    await rm(jobDirectory(id), { recursive: true, force: true }).catch(() => undefined);
    return Response.json({ error: safeError(error) }, { status: 500 });
  }
}
