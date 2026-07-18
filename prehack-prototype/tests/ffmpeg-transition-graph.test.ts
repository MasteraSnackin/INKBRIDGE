import assert from "node:assert/strict";
import test from "node:test";
import { installProjectAliasHook } from "./test-alias-hook.ts";

installProjectAliasHook();
const { buildTransitionFilterGraph } = await import("../lib/ffmpeg.ts");

const baseTransition = {
  effect: "panel-break" as const,
  direction: "action-to-ink" as const,
  wipeDirection: "left-to-right" as const,
  startSeconds: 1,
  endSeconds: 2,
  feather: 0.12,
  panelHoldFrames: 10,
};

test("Panel Break graph freezes both layers and draws a three-panel frame", () => {
  const graph = buildTransitionFilterGraph({
    duration: 6,
    sourceHasAudio: true,
    transition: baseTransition,
  });

  assert.equal(graph.totalFrames, 150);
  assert.equal(graph.totalSamples, 288_000);
  assert.equal((graph.filter.match(/freezeframes=/g) ?? []).length, 2);
  assert.equal((graph.filter.match(/drawbox=/g) ?? []).length, 3);
  assert.match(graph.filter, /freezeframes=first=25:last=34:replace=25/);
  assert.match(graph.filter, /between\(n,25,34\)/);
  assert.match(graph.filter, /\(N-35\)\/\(50-35\)/);
  assert.match(graph.filter, /trim=end_frame=150/);
  assert.match(graph.filter, /atrim=end_sample=288000/);
});

test("Brush Shift graph keeps the jagged compositor without panel filters", () => {
  const graph = buildTransitionFilterGraph({
    duration: 6,
    sourceHasAudio: false,
    transition: { ...baseTransition, effect: "brush-shift" },
  });

  assert.doesNotMatch(graph.filter, /freezeframes=/);
  assert.doesNotMatch(graph.filter, /drawbox=/);
  assert.match(graph.filter, /0\.048\*sin\(\(Y\/H\)\*37\+0\.7\)/);
  assert.match(graph.filter, /anullsrc=r=48000:cl=stereo/);
});
