import { randomUUID } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import {
  ensureJobDirectory,
  jobDirectory,
  jobFile,
  listRecentJobs,
  toPublicJob,
  writeJob,
} from "@/lib/job-store";
import {
  imageExtension,
  looksLikeImage,
  looksLikeMp4OrMov,
  probeVideo,
} from "@/lib/media";
import { sha256 } from "@/lib/hashing";
import { cleanOriginalName, isLoopbackRequest, safeError, sameOrigin } from "@/lib/security";
import {
  MAX_REFERENCE_BYTES,
  MAX_SOURCE_BYTES,
} from "@/lib/config";
import type { JobRecord, StoredMedia } from "@/lib/types";
import { validateDuration, validatePrompt } from "@/lib/validation";
import { snapSecondsToFrame } from "@/lib/render-spec";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VIDEO_TYPES = new Set(["video/mp4", "video/quicktime"]);
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const MAX_REQUEST_BYTES = 38 * 1024 * 1024;

function errorResponse(error: unknown, status = 400) {
  return Response.json({ error: safeError(error) }, { status });
}

export async function GET(request: Request) {
  if (!isLoopbackRequest(request)) return errorResponse("Local request rejected", 403);
  try {
    const requestedLimit = Number(new URL(request.url).searchParams.get("limit") ?? 12);
    const limit = Number.isFinite(requestedLimit) ? requestedLimit : 12;
    const jobs = await listRecentJobs(limit);
    return Response.json({ jobs: jobs.map(toPublicJob) }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return errorResponse(error, 500);
  }
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return errorResponse("Cross-origin request rejected", 403);
  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_REQUEST_BYTES) {
    return errorResponse("Upload request exceeds the 38 MB prototype limit", 413);
  }
  const id = randomUUID();

  try {
    await ensureJobDirectory(id);
    const form = await request.formData();
    const source = form.get("source");
    const reference = form.get("reference");
    const prompt = validatePrompt(form.get("prompt"));

    if (!(source instanceof File) || source.size === 0) {
      throw new Error("A source video is required");
    }
    if (!VIDEO_TYPES.has(source.type)) throw new Error("Source must be an MP4 or MOV file");
    if (source.size > MAX_SOURCE_BYTES) throw new Error("Source exceeds the 25 MB prototype limit");

    const sourceFileName = source.type === "video/quicktime" ? "source.mov" : "source.mp4";
    const sourceBytes = Buffer.from(await source.arrayBuffer());
    await writeFile(jobFile(id, sourceFileName), sourceBytes, { mode: 0o600 });
    if (!(await looksLikeMp4OrMov(jobFile(id, sourceFileName)))) {
      throw new Error("Source content is not a recognised MP4 or MOV file");
    }

    const sourceProbe = await probeVideo(jobFile(id, sourceFileName));
    validateDuration(sourceProbe.duration);
    const aspect = sourceProbe.width / sourceProbe.height;
    if (Math.abs(aspect - 16 / 9) > 0.02) {
      throw new Error("Prototype source must be 16:9 so both layers remain aligned");
    }

    const sourceRecord: StoredMedia = {
      fileName: sourceFileName,
      originalName: cleanOriginalName(source.name),
      mimeType: source.type,
      size: source.size,
      sha256: sha256(sourceBytes),
      ...sourceProbe,
    };

    let referenceRecord: StoredMedia | undefined;
    if (reference instanceof File && reference.size > 0) {
      if (!IMAGE_TYPES.has(reference.type)) throw new Error("Reference must be PNG, JPEG or WebP");
      if (reference.size > MAX_REFERENCE_BYTES) {
        throw new Error("Reference image exceeds the 10 MB prototype limit");
      }
      const referenceBytes = Buffer.from(await reference.arrayBuffer());
      if (!looksLikeImage(referenceBytes)) throw new Error("Reference content is not a recognised image");
      const referenceFileName = `reference.${imageExtension(reference.type)}`;
      await writeFile(jobFile(id, referenceFileName), referenceBytes, { mode: 0o600 });
      referenceRecord = {
        fileName: referenceFileName,
        originalName: cleanOriginalName(reference.name),
        mimeType: reference.type,
        size: reference.size,
        sha256: sha256(referenceBytes),
      };
    }

    const now = new Date().toISOString();
    const startSeconds = snapSecondsToFrame(sourceProbe.duration * 0.34);
    const endSeconds = snapSecondsToFrame(sourceProbe.duration * 0.64);
    const job: JobRecord = {
      schemaVersion: "inkbridge-prototype-job-v1",
      id,
      createdAt: now,
      updatedAt: now,
      status: "uploaded",
      mode: null,
      prompt,
      source: sourceRecord,
      reference: referenceRecord,
      transition: {
        effect: "brush-shift",
        direction: "action-to-ink",
        wipeDirection: "left-to-right",
        startSeconds,
        endSeconds,
        feather: 0.1,
        panelHoldFrames: 10,
      },
      events: [{
        at: now,
        stage: "source",
        message: referenceRecord
          ? "Source clip and style reference validated locally"
          : "Source clip validated locally",
      }],
    };
    await writeJob(job);
    return Response.json({ job: toPublicJob(job) }, { status: 201 });
  } catch (error) {
    await rm(jobDirectory(id), { recursive: true, force: true }).catch(() => undefined);
    return errorResponse(error);
  }
}
