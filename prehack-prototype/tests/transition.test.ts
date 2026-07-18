import assert from "node:assert/strict";
import test from "node:test";
import {
  isPanelActiveAtTime,
  panelPreviewMediaTime,
  panelFrameWindow,
  transitionClipPath,
  transitionEdgeBoundary,
  transitionMaskImage,
  transitionProgress,
} from "../lib/transition.ts";

test("transition progress is clamped around the selected interval", () => {
  assert.equal(transitionProgress(1, 2, 4), 0);
  assert.equal(transitionProgress(2, 2, 4), 0);
  assert.equal(transitionProgress(3, 2, 4), 0.5);
  assert.equal(transitionProgress(4, 2, 4), 1);
  assert.equal(transitionProgress(8, 2, 4), 1);
});

test("the deterministic edge is jagged between exact endpoint states", () => {
  assert.equal(transitionEdgeBoundary(0, 0.4), 0);
  assert.equal(transitionEdgeBoundary(1, 0.4), 1);
  assert.notEqual(
    transitionEdgeBoundary(0.5, 0.15),
    transitionEdgeBoundary(0.5, 0.65),
  );
  assert.equal(
    transitionEdgeBoundary(0.5, 0.4),
    transitionEdgeBoundary(0.5, 0.4),
  );
});

test("preview clip paths are jagged polygons on the correct ink side", () => {
  const actionLeft = transitionClipPath(0.5, "action-to-ink", "left-to-right");
  const actionRight = transitionClipPath(0.5, "action-to-ink", "right-to-left");
  const removeLeft = transitionClipPath(0.5, "ink-to-action", "left-to-right");
  const removeRight = transitionClipPath(0.5, "ink-to-action", "right-to-left");

  assert.match(actionLeft, /^polygon\(0% 0%,/);
  assert.match(actionRight, /^polygon\(100% 0%, 100% 100%,/);
  assert.match(removeLeft, /^polygon\(100% 0%, 100% 100%,/);
  assert.match(removeRight, /^polygon\(0% 0%,/);
  assert.notEqual(actionLeft, removeRight);
  assert.doesNotMatch(actionLeft, /inset/);
});

test("preview feather masks follow direction and respond to brush width", () => {
  const leftNarrow = transitionMaskImage(0.5, "action-to-ink", "left-to-right", 0.05);
  const leftWide = transitionMaskImage(0.5, "action-to-ink", "left-to-right", 0.3);
  const right = transitionMaskImage(0.5, "ink-to-action", "left-to-right", 0.1);

  assert.match(leftNarrow, /^linear-gradient\(to right, black/);
  assert.match(right, /^linear-gradient\(to right, transparent/);
  assert.notEqual(leftNarrow, leftWide);
  assert.equal(transitionMaskImage(0, "action-to-ink", "left-to-right", 0.1), "none");
  assert.equal(transitionMaskImage(1, "action-to-ink", "left-to-right", 0.1), "none");
});

test("panel activity covers exactly the selected output frames", () => {
  assert.deepEqual(panelFrameWindow(2.12, 10), {
    startFrame: 53,
    endFrameExclusive: 63,
  });
  assert.equal(isPanelActiveAtTime(2.08, 2.12, 10), false);
  assert.equal(isPanelActiveAtTime(2.12, 2.12, 10), true);
  assert.equal(isPanelActiveAtTime(2.48, 2.12, 10), true);
  assert.equal(isPanelActiveAtTime(2.52, 2.12, 10), false);
  assert.equal(panelPreviewMediaTime(2.32, 2.12, 10), 2.12);
  assert.equal(panelPreviewMediaTime(2.52, 2.12, 10), 2.52);
});
