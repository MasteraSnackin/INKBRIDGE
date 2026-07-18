import assert from "node:assert/strict";
import test from "node:test";
import {
  falKeyRemovalIsLocked,
  falKeyReplacementIsLocked,
} from "../lib/fal-key-policy.ts";

test("a missing or rejected key can be entered to recover an active fal job", () => {
  assert.equal(
    falKeyReplacementIsLocked(false, true, {
      configured: false,
      verification: "unverified",
    }),
    false,
  );
  assert.equal(
    falKeyReplacementIsLocked(false, true, {
      configured: true,
      verification: "rejected",
    }),
    false,
  );
});

test("an accepted or unverified loaded key cannot change during an active fal job", () => {
  assert.equal(
    falKeyReplacementIsLocked(false, true, {
      configured: true,
      verification: "accepted",
    }),
    true,
  );
  assert.equal(
    falKeyReplacementIsLocked(false, true, {
      configured: true,
      verification: "unverified",
    }),
    true,
  );
});

test("credential operations lock replacement and active jobs always lock removal", () => {
  assert.equal(
    falKeyReplacementIsLocked(true, false, {
      configured: false,
      verification: "unverified",
    }),
    true,
  );
  assert.equal(falKeyRemovalIsLocked(false, true), true);
  assert.equal(falKeyRemovalIsLocked(false, false), false);
});
