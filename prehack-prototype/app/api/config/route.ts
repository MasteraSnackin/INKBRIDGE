import { FAL_ESTIMATED_PRICE_PER_SECOND_USD } from "@/lib/config";
import {
  getFalCredentialStatus,
  hasActiveFalCredentialOperations,
} from "@/lib/fal-credentials";
import {
  falKeyRemovalIsLocked,
  falKeyReplacementIsLocked,
} from "@/lib/fal-key-policy";
import { hasActiveFalJobs } from "@/lib/job-store";
import { OUTPUT_FPS, OUTPUT_HEIGHT, OUTPUT_WIDTH, RENDERER_VERSION } from "@/lib/render-spec";
import { FAL_ENDPOINT } from "@/lib/types";
import { isLoopbackRequest } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!isLoopbackRequest(request)) {
    return Response.json({ error: "Local request rejected" }, { status: 403 });
  }
  const [falKey, activeFalJob] = await Promise.all([
    getFalCredentialStatus(),
    hasActiveFalJobs(),
  ]);
  const activeCredentialOperation = hasActiveFalCredentialOperations();
  return Response.json({
    falConfigured: falKey.configured,
    falKeySource: falKey.source,
    falKeyVerification: falKey.verification,
    falKeyLocked: falKeyReplacementIsLocked(
      activeCredentialOperation,
      activeFalJob,
      falKey,
    ),
    falKeyRemovalLocked: falKeyRemovalIsLocked(activeCredentialOperation, activeFalJob),
    prototype: true,
    submissionEligible: false,
    falEndpoint: FAL_ENDPOINT,
    falEstimatedPricePerSecondUsd: FAL_ESTIMATED_PRICE_PER_SECOND_USD,
    falResolution: "720p",
    falAudioSetting: "origin",
    output: {
      width: OUTPUT_WIDTH,
      height: OUTPUT_HEIGHT,
      fps: OUTPUT_FPS,
      rendererVersion: RENDERER_VERSION,
    },
  }, { headers: { "Cache-Control": "no-store" } });
}
