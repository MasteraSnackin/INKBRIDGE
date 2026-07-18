import {
  MAX_DURATION_SECONDS,
  MIN_DURATION_SECONDS,
} from "@/lib/config";
import {
  finalFrameSeconds,
  frameForSeconds,
  OUTPUT_FPS,
  snapSecondsToFrame,
} from "@/lib/render-spec";
import type {
  TransitionDirection,
  TransitionEffect,
  TransitionSpec,
  WipeDirection,
} from "@/lib/types";

export function validateDuration(duration: number): void {
  if (duration < MIN_DURATION_SECONDS || duration > MAX_DURATION_SECONDS) {
    throw new Error(
      `Source video must be between ${MIN_DURATION_SECONDS} and ${MAX_DURATION_SECONDS} seconds`,
    );
  }
}

export function validatePrompt(value: FormDataEntryValue | null): string {
  const prompt = String(value ?? "").trim();
  if (prompt.length < 12 || prompt.length > 4000) {
    throw new Error("Prompt must contain between 12 and 4,000 characters");
  }
  return prompt;
}

export function validateSeed(value: unknown): number {
  const seed = Number(value);
  if (!Number.isInteger(seed) || seed < 0 || seed > 2_147_483_647) {
    throw new Error("Seed must be a whole number between 0 and 2,147,483,647");
  }
  return seed;
}

function finiteNumber(value: unknown, label: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`${label} must be a number`);
  return parsed;
}

export function validateTransition(
  input: unknown,
  duration: number,
): TransitionSpec {
  if (!input || typeof input !== "object") throw new Error("Missing transition settings");
  const value = input as Record<string, unknown>;
  const effect = value.effect as TransitionEffect;
  const direction = value.direction as TransitionDirection;
  const wipeDirection = value.wipeDirection as WipeDirection;

  if (!(["brush-shift", "panel-break"] as const).includes(effect)) {
    throw new Error("Invalid transition effect");
  }
  if (!(["action-to-ink", "ink-to-action"] as const).includes(direction)) {
    throw new Error("Invalid transition direction");
  }
  if (!(["left-to-right", "right-to-left"] as const).includes(wipeDirection)) {
    throw new Error("Invalid wipe direction");
  }

  const startSeconds = finiteNumber(value.startSeconds, "Start time");
  const endSeconds = finiteNumber(value.endSeconds, "End time");
  const feather = finiteNumber(value.feather, "Feather");
  const panelHoldFrames = finiteNumber(
    value.panelHoldFrames ?? (effect === "brush-shift" ? 10 : undefined),
    "Panel hold",
  );

  if (
    !Number.isInteger(panelHoldFrames) ||
    panelHoldFrames < 8 ||
    panelHoldFrames > 12
  ) {
    throw new Error("Panel hold must be a whole number between 8 and 12 frames");
  }

  const frameTolerance = 0.0001;
  if (
    Math.abs(startSeconds - snapSecondsToFrame(startSeconds)) > frameTolerance ||
    Math.abs(endSeconds - snapSecondsToFrame(endSeconds)) > frameTolerance
  ) {
    throw new Error(`Transition times must align to the ${OUTPUT_FPS} fps output frame grid`);
  }

  const startFrame = frameForSeconds(startSeconds);
  const endFrame = frameForSeconds(endSeconds);
  if (
    startSeconds < 0 ||
    endSeconds > finalFrameSeconds(duration) ||
    endFrame - startFrame < 5
  ) {
    throw new Error("Transition must fit within the output frame range and last at least 0.2 seconds");
  }
  if (feather < 0.01 || feather > 0.35) {
    throw new Error("Feather must be between 0.01 and 0.35");
  }

  if (
    effect === "panel-break" &&
    endFrame - startFrame < panelHoldFrames + 4
  ) {
    throw new Error("Panel Break needs its hold plus at least five reveal frames");
  }

  return {
    effect,
    direction,
    wipeDirection,
    startSeconds,
    endSeconds,
    feather,
    panelHoldFrames,
  };
}
