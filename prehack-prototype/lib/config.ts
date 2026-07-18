import path from "node:path";
import { hasFalCredential } from "@/lib/fal-credentials";

export { OUTPUT_FPS, OUTPUT_HEIGHT, OUTPUT_WIDTH } from "@/lib/render-spec";

export const MAX_SOURCE_BYTES = 25 * 1024 * 1024;
export const MAX_REFERENCE_BYTES = 10 * 1024 * 1024;
export const MIN_DURATION_SECONDS = 2;
export const MAX_DURATION_SECONDS = 10;
export const FAL_ESTIMATED_PRICE_PER_SECOND_USD = 0.1;

export const FFMPEG_PATH = process.env.FFMPEG_PATH || "ffmpeg";
export const FFPROBE_PATH = process.env.FFPROBE_PATH || "ffprobe";

export const DATA_ROOT = process.env.INKBRIDGE_DATA_ROOT
  ? path.resolve(process.env.INKBRIDGE_DATA_ROOT)
  : path.join(process.cwd(), ".inkbridge-data");

export function isFalConfigured(): boolean {
  return hasFalCredential();
}
