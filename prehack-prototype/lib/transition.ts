export type VisualDirection = "action-to-ink" | "ink-to-action";
export type VisualWipeDirection = "left-to-right" | "right-to-left";

const DEFAULT_PREVIEW_FPS = 25;
const EDGE_SAMPLES = 24;

function clampUnit(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function edgeNoise(yFraction: number): number {
  const y = clampUnit(yFraction);
  return (
    0.048 * Math.sin(y * 37 + 0.7) +
    0.022 * Math.sin(y * 113 + 1.9) +
    0.012 * Math.sin(y * 251 + 0.2)
  );
}

export function transitionProgress(time: number, start: number, end: number): number {
  if (time <= start) return 0;
  if (time >= end) return 1;
  return (time - start) / (end - start);
}

/**
 * Returns the extent of the second video layer measured from the selected wipe
 * origin. The same three sine terms are used by the FFmpeg mask expression.
 */
export function transitionEdgeBoundary(
  progress: number,
  yFraction: number,
): number {
  const clampedProgress = clampUnit(progress);
  // The renderer hard-clamps its first and final transition frames as well.
  if (clampedProgress === 0 || clampedProgress === 1) return clampedProgress;
  return clampUnit(clampedProgress - edgeNoise(yFraction));
}

function percent(value: number): string {
  return `${Number((value * 100).toFixed(2))}%`;
}

function edgePoints(
  progress: number,
  xForExtent: (extent: number) => number,
): string[] {
  return Array.from({ length: EDGE_SAMPLES + 1 }, (_, index) => {
    const yFraction = index / EDGE_SAMPLES;
    const extent = transitionEdgeBoundary(progress, yFraction);
    return `${percent(xForExtent(extent))} ${percent(yFraction)}`;
  });
}

function leftRegion(progress: number, invertExtent = false): string {
  const points = edgePoints(
    progress,
    invertExtent ? (extent) => 1 - extent : (extent) => extent,
  );
  return `polygon(0% 0%, ${points.join(", ")}, 0% 100%)`;
}

function rightRegion(progress: number, invertExtent = false): string {
  const points = edgePoints(
    progress,
    invertExtent ? (extent) => 1 - extent : (extent) => extent,
  ).reverse();
  return `polygon(100% 0%, 100% 100%, ${points.join(", ")})`;
}

/**
 * CSS clip polygon for the visible ink video. The FFmpeg compositor always
 * reveals its second layer; for Ink to Action the ink video is the first layer,
 * so this polygon returns the complement of that reveal.
 */
export function transitionClipPath(
  progress: number,
  direction: VisualDirection,
  wipeDirection: VisualWipeDirection,
): string {
  if (direction === "action-to-ink") {
    return wipeDirection === "left-to-right"
      ? leftRegion(progress)
      : rightRegion(progress, true);
  }

  return wipeDirection === "left-to-right"
    ? rightRegion(progress)
    : leftRegion(progress, true);
}

/**
 * Approximate the renderer's feathered mask in the browser. The clip polygon
 * supplies the deterministic dry-brush contour; this gradient softens the
 * visible side over the same normalised width used by the FFmpeg recipe.
 */
export function transitionMaskImage(
  progress: number,
  direction: VisualDirection,
  wipeDirection: VisualWipeDirection,
  feather: number,
): string {
  const clampedProgress = clampUnit(progress);
  if (clampedProgress === 0 || clampedProgress === 1) return "none";

  const safeFeather = Math.max(0.01, Math.min(0.35, feather));
  const boundary = wipeDirection === "left-to-right"
    ? clampedProgress
    : 1 - clampedProgress;
  const lower = clampUnit(boundary - safeFeather / 2);
  const upper = clampUnit(boundary + safeFeather / 2);
  const inkVisibleFromLeft =
    (direction === "action-to-ink") === (wipeDirection === "left-to-right");

  if (inkVisibleFromLeft) {
    return `linear-gradient(to right, black 0%, black ${percent(lower)}, transparent ${percent(upper)}, transparent 100%)`;
  }
  return `linear-gradient(to right, transparent 0%, transparent ${percent(lower)}, black ${percent(upper)}, black 100%)`;
}

export function panelFrameWindow(
  startSeconds: number,
  panelHoldFrames: number,
  fps = DEFAULT_PREVIEW_FPS,
): { startFrame: number; endFrameExclusive: number } {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : DEFAULT_PREVIEW_FPS;
  const startFrame = Math.max(0, Math.round(startSeconds * safeFps));
  const holdFrames = Math.max(0, Math.trunc(panelHoldFrames));
  return { startFrame, endFrameExclusive: startFrame + holdFrames };
}

export function isPanelActiveAtTime(
  timeSeconds: number,
  startSeconds: number,
  panelHoldFrames: number,
  fps = DEFAULT_PREVIEW_FPS,
): boolean {
  const { startFrame, endFrameExclusive } = panelFrameWindow(
    startSeconds,
    panelHoldFrames,
    fps,
  );
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : DEFAULT_PREVIEW_FPS;
  const currentFrame = Math.max(0, Math.round(timeSeconds * safeFps));
  return currentFrame >= startFrame && currentFrame < endFrameExclusive;
}

/** The media frame displayed for a requested timeline position in preview. */
export function panelPreviewMediaTime(
  timelineSeconds: number,
  startSeconds: number,
  panelHoldFrames: number,
  fps = DEFAULT_PREVIEW_FPS,
): number {
  return isPanelActiveAtTime(
    timelineSeconds,
    startSeconds,
    panelHoldFrames,
    fps,
  )
    ? startSeconds
    : timelineSeconds;
}
