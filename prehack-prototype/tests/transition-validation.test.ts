import assert from "node:assert/strict";
import test from "node:test";
import { installProjectAliasHook } from "./test-alias-hook.ts";

installProjectAliasHook();
const { validateTransition } = await import("../lib/validation.ts");

const validPanelBreak = {
  effect: "panel-break",
  direction: "action-to-ink",
  wipeDirection: "left-to-right",
  startSeconds: 1,
  endSeconds: 2,
  feather: 0.12,
  panelHoldFrames: 10,
};

test("transition validation accepts Panel Break and preserves its hold", () => {
  assert.deepEqual(validateTransition(validPanelBreak, 6), validPanelBreak);
});

test("Brush Shift uses the ten-frame hold default for a legacy request", () => {
  const transition = validateTransition(
    { ...validPanelBreak, effect: "brush-shift", panelHoldFrames: undefined },
    6,
  );
  assert.equal(transition.panelHoldFrames, 10);
});

test("transition validation rejects unknown effects and invalid hold values", () => {
  assert.throws(
    () => validateTransition({ ...validPanelBreak, effect: "page-turn" }, 6),
    /Invalid transition effect/,
  );
  for (const panelHoldFrames of [7, 12.5, 13]) {
    assert.throws(
      () => validateTransition({ ...validPanelBreak, panelHoldFrames }, 6),
      /whole number between 8 and 12 frames/,
    );
  }
});

test("Panel Break hold must fit inside its transition", () => {
  assert.throws(
    () =>
      validateTransition(
        { ...validPanelBreak, endSeconds: 1.2, panelHoldFrames: 8 },
        6,
      ),
    /hold plus at least five reveal frames/,
  );
});
