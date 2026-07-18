export const OUTPUT_WIDTH = 1280;
export const OUTPUT_HEIGHT = 720;
export const OUTPUT_FPS = 25;
export const RENDERER_VERSION = "inkbridge-ffmpeg-v2";

export function frameForSeconds(seconds: number): number {
  return Math.round(seconds * OUTPUT_FPS);
}

export function secondsForFrame(frame: number): number {
  return Number((frame / OUTPUT_FPS).toFixed(2));
}

export function snapSecondsToFrame(seconds: number): number {
  return secondsForFrame(frameForSeconds(seconds));
}

export function finalFrameSeconds(duration: number): number {
  return secondsForFrame(Math.max(1, Math.floor(duration * OUTPUT_FPS) - 1));
}
