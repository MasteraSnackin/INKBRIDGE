import {
  frameForSeconds,
  OUTPUT_FPS,
  OUTPUT_HEIGHT,
  OUTPUT_WIDTH,
  RENDERER_VERSION,
} from "@/lib/render-spec";
import type { JobRecord, StoredMedia } from "@/lib/types";
import { sanitiseFalRecord, sanitisePublicText } from "@/lib/public-fal";

function artifact(media: StoredMedia | undefined) {
  if (!media) return null;
  return {
    originalName: media.originalName,
    mimeType: media.mimeType,
    bytes: media.size,
    sha256: media.sha256,
    durationSeconds: media.duration,
    width: media.width,
    height: media.height,
    fps: media.fps,
    hasAudio: media.hasAudio,
  };
}

export function buildProvenance(job: JobRecord, exportedAt = new Date().toISOString()) {
  const safeFal = job.fal ? sanitiseFalRecord(job.fal) : undefined;
  const safeEvents = (job.events ?? []).map((event) => ({
    at: event.at,
    stage: sanitisePublicText(event.stage),
    message: sanitisePublicText(event.message),
  }));
  const safeJob = {
    ...job,
    fal: safeFal,
    prompt: sanitisePublicText(job.prompt),
    error: job.error ? sanitisePublicText(job.error) : undefined,
    events: safeEvents,
  };

  return {
    schemaVersion: "inkbridge-provenance-v1",
    notice: "Disposable pre-hack prototype record; not an official hackathon Session Log.",
    exportedAt,
    executionProof: {
      jobId: job.id,
      status: job.status,
      mode: job.mode,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      requestId: safeFal?.requestId,
      queueStatus: safeFal?.queueStatus,
      lastCheckedAt: safeFal?.lastCheckedAt,
      events: safeEvents,
    },
    renderer: {
      version: RENDERER_VERSION,
      engine: "FFmpeg procedural maskedmerge",
      output: {
        width: OUTPUT_WIDTH,
        height: OUTPUT_HEIGHT,
        fps: OUTPUT_FPS,
        videoCodec: "H.264",
        audioCodec: "AAC",
      },
    },
    transitionRecipe: {
      ...job.transition,
      startFrame: frameForSeconds(job.transition.startSeconds),
      endFrame: frameForSeconds(job.transition.endSeconds),
    },
    generationRecipe: job.fal
      ? {
          provider: "fal",
          endpoint: job.fal.endpoint,
          requestId: job.fal.requestId,
          requestedSeed: job.fal.input.seed,
          actualSeed: job.fal.seed,
          actualPrompt: safeFal?.actualPrompt,
          estimatedCostUsd: job.fal.estimatedCostUsd,
          pricePerSecondUsd: job.fal.pricePerSecondUsd,
          input: safeFal?.input,
          estimateOnly: true,
          pricingCheckedAt: "2026-07-18",
          pricingSource: "https://fal.ai/models/fal-ai/wan/v2.7/edit-video",
        }
      : {
          provider: "local",
          mode: job.mode,
          description: "Non-AI monochrome timing simulation",
        },
    artifacts: {
      source: artifact(job.source),
      reference: artifact(job.reference),
      styled: artifact(job.styled),
      render: artifact(job.render),
    },
    job: safeJob,
  };
}
